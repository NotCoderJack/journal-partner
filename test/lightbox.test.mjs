/**
 * Unit tests for the pure lightbox gesture helpers (src/lightbox-gesture.ts).
 *
 * Bundled with esbuild and run under Node's built-in test runner; the DOM
 * layer (Modal, pointer events) is exercised manually / in-app.
 *
 * Run with: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const outfile = path.join(tmpdir(), `jp-lightbox-test-${process.pid}.mjs`);
await build({
  entryPoints: [new URL('../src/lightbox-gesture.ts', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'silent',
});
const G = await import(pathToFileURL(outfile).href);

test('clampScale bounds the zoom range and neutralises non-finite input', () => {
  assert.equal(G.clampScale(2), 2);
  assert.equal(G.clampScale(0.5), G.MIN_SCALE);
  assert.equal(G.clampScale(99), G.MAX_SCALE);
  assert.equal(G.clampScale(NaN), G.MIN_SCALE);
  assert.equal(G.clampScale(Infinity), G.MAX_SCALE);
});

test('zoomAroundPoint keeps the point under the cursor fixed', () => {
  const t0 = { x: 0, y: 0, scale: 1 };
  const t1 = G.zoomAroundPoint(t0, 2, 100, 50);
  assert.equal(t1.scale, 2);
  // Content coordinate under (100, 50) must be identical before and after.
  assert.equal((100 - t1.x) / t1.scale, (100 - t0.x) / t0.scale);
  assert.equal((50 - t1.y) / t1.scale, (50 - t0.y) / t0.scale);

  // Zooming back out around the same point restores the original transform.
  const t2 = G.zoomAroundPoint(t1, 0.5, 100, 50);
  assert.ok(Math.abs(t2.x - t0.x) < 1e-9);
  assert.ok(Math.abs(t2.y - t0.y) < 1e-9);
  assert.ok(Math.abs(t2.scale - t0.scale) < 1e-9);
});

test('zoomAroundPoint clamps through clampScale on extreme factors', () => {
  const t = G.zoomAroundPoint({ x: 0, y: 0, scale: G.MAX_SCALE }, 10, 0, 0);
  assert.equal(t.scale, G.MAX_SCALE);
});

test('clampTranslate keeps the image covering the viewport', () => {
  const identity = G.clampTranslate({ x: 40, y: -30, scale: 1 }, 400, 800, 300, 500);
  // Content smaller than the viewport cannot be panned at all.
  assert.deepEqual(identity, { scale: 1, x: 0, y: 0 });

  // Zoomed past the viewport width but not height: x bounded, y bounded.
  const zoomed = G.clampTranslate({ x: 999, y: -999, scale: 2 }, 400, 800, 300, 500);
  assert.equal(zoomed.scale, 2);
  assert.equal(zoomed.x, 100); // (300*2 - 400) / 2
  assert.equal(zoomed.y, -100); // (500*2 - 800) / 2, input -999 clamps to the lower bound
});

test('isTap accepts short still gestures and rejects slow or moving ones', () => {
  assert.equal(G.isTap(1000, 1150, 0, 0), true);
  assert.equal(G.isTap(1000, 1300, 3, 4), true);
  assert.equal(G.isTap(1000, 1400, 0, 0), false); // too slow
  assert.equal(G.isTap(1000, 1100, 20, 0), false); // too far
});

test('double-tap zoom around a tap point stays inside the viewport bounds', () => {
  let t = { x: 0, y: 0, scale: 1 };
  // Simulate double-tap at (350, 400) on a 700x900 viewport with a
  // 600x800 image: zoom in, pan away, zoom out again.
  t = G.clampTranslate(G.zoomAroundPoint(t, G.DOUBLE_TAP_SCALE / t.scale, 350, 400), 700, 900, 600, 800);
  assert.equal(t.scale, G.DOUBLE_TAP_SCALE);
  assert.ok(Math.abs(t.x) <= (600 * t.scale - 700) / 2 + 1e-9);
  assert.ok(Math.abs(t.y) <= (800 * t.scale - 900) / 2 + 1e-9);
  t = G.clampTranslate(G.zoomAroundPoint(t, 1 / t.scale, 350, 400), 700, 900, 600, 800);
  assert.deepEqual(t, { scale: 1, x: 0, y: 0 });
});
