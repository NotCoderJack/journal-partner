/**
 * Unit tests for the card layout engine's decision logic (src/card-layout.ts).
 *
 * Bundled with esbuild and run under Node's built-in test runner — the
 * measure/decide pair is pure logic; DOM application is covered by the
 * headless-Chrome suite.
 *
 * Run with: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const outfile = path.join(tmpdir(), `jp-card-layout-test-${process.pid}.mjs`);
await build({
  entryPoints: [new URL('../src/card-layout.ts', import.meta.url).pathname],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'silent',
});
const CL = await import(pathToFileURL(outfile).href);

const metrics = (over = {}) => ({
  textLength: 100,
  paragraphs: 2,
  imageCount: 0,
  audioCount: 0,
  hasTask: false,
  ...over,
});

test('media shapes win: 1 figure, 2 gallery, 3-4 mosaic, 5+ album', () => {
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 1 })), 'figure');
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 2 })), 'gallery');
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 3 })), 'mosaic');
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 4 })), 'mosaic');
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 5 })), 'album');
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 12 })), 'album');
});

test('media shapes beat text shapes regardless of length', () => {
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 1, textLength: 500 })), 'figure');
  assert.equal(CL.decideCardTemplate(metrics({ imageCount: 2, textLength: 10 })), 'gallery');
});

test('short pure text renders as brief standfirst', () => {
  assert.equal(CL.decideCardTemplate(metrics({ textLength: 10 })), 'brief');
  assert.equal(CL.decideCardTemplate(metrics({ textLength: CL.BRIEF_MAX_CHARS })), 'brief');
});

test('long or multi-paragraph pure text renders as essay', () => {
  assert.equal(CL.decideCardTemplate(metrics({ textLength: CL.ESSAY_MIN_CHARS })), 'essay');
  assert.equal(CL.decideCardTemplate(metrics({ paragraphs: CL.ESSAY_MIN_PARAGRAPHS })), 'essay');
});

test('mid-length text and task/audio entries stay standard', () => {
  assert.equal(CL.decideCardTemplate(metrics({ textLength: 100 })), 'standard');
  assert.equal(CL.decideCardTemplate(metrics({ textLength: CL.BRIEF_MAX_CHARS + 1 })), 'standard');
  assert.equal(CL.decideCardTemplate(metrics({ textLength: 10, hasTask: true })), 'standard');
  assert.equal(CL.decideCardTemplate(metrics({ textLength: 10, audioCount: 1 })), 'standard');
});

test('shapeOf maps width/height ratios to editorial shapes', () => {
  assert.equal(CL.shapeOf(0.3), 'tall'); // long screenshot
  assert.equal(CL.shapeOf(0.8), 'portrait');
  assert.equal(CL.shapeOf(1), 'square');
  assert.equal(CL.shapeOf(1.5), 'landscape');
  assert.equal(CL.shapeOf(2.2), 'wide'); // panorama
});
