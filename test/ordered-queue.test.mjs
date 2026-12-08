import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const outfile = path.join(tmpdir(), `jp-ordered-queue-${process.pid}.mjs`);
await build({ entryPoints: [new URL('../src/ordered-queue.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const { OrderedCompletionQueue } = await import(pathToFileURL(outfile).href);

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('completion order follows submission order even when inner tasks resolve out of order', async () => {
  const queue = new OrderedCompletionQueue();
  const landed = [];
  // Task 1 resolves slowly, task 2 resolves fast — the queue must still
  // append task 1 before task 2.
  const t1 = queue.run(async () => { await tick(60); landed.push(1); return 'one'; });
  const t2 = queue.run(async () => { await tick(5); landed.push(2); return 'two'; });
  assert.equal(await t1, 'one');
  assert.equal(await t2, 'two');
  assert.deepEqual(landed, [1, 2]);
});

test('REGRESSION: a task never awaits its own promise (self-deadlock guard)', async () => {
  // The shipped bug: the queue tail was read lazily at completion time, so
  // the LATEST task awaited itself and wedged the chain forever. Here every
  // task registers before any resolves, exactly the pattern that deadlocked.
  const queue = new OrderedCompletionQueue();
  const landed = [];
  const tasks = [1, 2, 3].map((i) =>
    queue.run(async () => { await tick(20 * (4 - i)); landed.push(i); }));
  // 5s watchdog: a deadlock would leave these promises pending forever.
  await Promise.race([Promise.all(tasks), tick(5000).then(() => { throw new Error('DEADLOCK: queue never drained'); })]);
  assert.deepEqual(landed, [1, 2, 3]);
});

test('a failing task propagates to its caller but the chain continues', async () => {
  const queue = new OrderedCompletionQueue();
  const landed = [];
  const failing = queue.run(async () => { await tick(5); throw new Error('boom'); });
  const later = queue.run(async () => { landed.push('after-failure'); return 'ok'; });
  await assert.rejects(() => failing, /boom/);
  assert.equal(await later, 'ok');
  assert.deepEqual(landed, ['after-failure']);
});

test('single task completes (no self-wait even as the only queue entry)', async () => {
  const queue = new OrderedCompletionQueue();
  const result = await Promise.race([
    queue.run(async () => 'only'),
    tick(2000).then(() => { throw new Error('DEADLOCK on single task'); }),
  ]);
  assert.equal(result, 'only');
});
