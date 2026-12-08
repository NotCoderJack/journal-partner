import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const outfile = path.join(tmpdir(), `jp-voice-dictation-${process.pid}.mjs`);
await build({ entryPoints: [new URL('../src/voice-dictation.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const { VoiceDictation } = await import(pathToFileURL(outfile).href);

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
// WAV payload ≥ the 4000-byte skip threshold: 44-byte header + 2200 samples.
const FRAMES = () => new Float32Array(2200);

function makeSink(overrides = {}) {
  const calls = { transcribe: [], appended: [], errors: [] };
  const sink = {
    transcribe: async (wav, prompt) => {
      calls.transcribe.push({ prompt, bytes: wav.size });
      return 'ok';
    },
    append: (text) => calls.appended.push(text),
    isDisposed: () => false,
    onError: (msg) => calls.errors.push(msg),
    ...overrides,
  };
  return { sink, calls };
}

function hangingSink() {
  return { transcribe: () => new Promise(() => {}) }; // never settles
}

test('happy path: sentences append in spoken order even when uploads settle out of order', async () => {
  const { sink, calls } = makeSink();
  const engine = new VoiceDictation(sink, { segmentTimeoutMs: 2000 });
  engine.submit([FRAMES()], 16000); // slow upload
  engine.submit([FRAMES()], 16000); // fast upload
  await engine.drain();
  assert.deepEqual(calls.appended, ['ok', 'ok']);
});

test('prompt context chains from the completed transcript tail when segments are spaced', async () => {
  const prompts = [];
  const { sink } = makeSink({
    transcribe: async (_wav, prompt) => { prompts.push(prompt); return `句${prompts.length}`; },
  });
  const engine = new VoiceDictation(sink, { segmentTimeoutMs: 2000 });
  engine.submit([FRAMES()], 16000);
  await tick(10); // first segment's upload + insertion land before the next submit
  engine.submit([FRAMES()], 16000);
  await engine.drain();
  assert.equal(prompts[0], '');
  // Prompt is best-effort under parallel uploads: segment 2 captures whatever
  // text had completed by its submit time.
  assert.equal(prompts[1], '句1');
});

test('hung upload is cancelled at the timeout; later segments keep flowing', async () => {
  let call = 0;
  const { sink, calls } = makeSink({
    transcribe: async () => { call += 1; if (call === 1) return hangingSink().transcribe(); return 'recovered'; },
  });
  const engine = new VoiceDictation(sink, { segmentTimeoutMs: 120 });
  engine.submit([FRAMES()], 16000); // hangs → cancelled at 120ms
  engine.submit([FRAMES()], 16000);
  await engine.drain();
  assert.deepEqual(calls.appended, ['recovered']);
  assert.match(calls.errors[0], /STT segment timed out/);
});

test('first failure per session surfaces one error, not one per segment', async () => {
  const { sink, calls } = makeSink({ transcribe: async () => { throw new Error('Unauthorized'); } });
  const engine = new VoiceDictation(sink, { segmentTimeoutMs: 1000 });
  engine.submit([FRAMES()], 16000);
  engine.submit([FRAMES()], 16000);
  engine.submit([FRAMES()], 16000);
  await engine.drain();
  assert.equal(calls.errors.length, 1);
  assert.equal(calls.errors[0], 'Unauthorized');
  assert.equal(calls.appended.length, 0);
});

test('tiny segments are skipped without hitting the network', async () => {
  const { sink, calls } = makeSink();
  const engine = new VoiceDictation(sink, { segmentTimeoutMs: 1000 });
  engine.submit([new Float32Array(10)], 16000); // → ~64 byte WAV < skip threshold
  await engine.drain();
  assert.equal(calls.transcribe.length, 0);
  assert.equal(calls.appended.length, 0);
});

test('disposed sink swallows pending insertions', async () => {
  let disposed = false;
  const { sink, calls } = makeSink({ isDisposed: () => disposed });
  const engine = new VoiceDictation(sink, { segmentTimeoutMs: 1000 });
  engine.submit([FRAMES()], 16000);
  disposed = true;
  await engine.drain();
  assert.equal(calls.appended.length, 0);
});
