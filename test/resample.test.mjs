import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const outfile = path.join(tmpdir(), `jp-audio-resample-${process.pid}.mjs`);
await build({ entryPoints: [new URL('../src/audio-resample.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const { TARGET_SAMPLE_RATE, encodeWav, mergeFrames, resampleTo16k } = await import(pathToFileURL(outfile).href);

function sine(lengthSamples, sampleRate, freqHz) {
  const out = new Float32Array(lengthSamples);
  for (let i = 0; i < lengthSamples; i++) out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  return out;
}

function rms(values) {
  let sum = 0;
  for (const v of values) sum += v * v;
  return Math.sqrt(sum / values.length);
}

test('mergeFrames concatenates frames in order', () => {
  const merged = mergeFrames([Float32Array.from([1, 2]), Float32Array.from([3]), Float32Array.from([]), Float32Array.from([4, 5])]);
  assert.deepEqual([...merged], [1, 2, 3, 4, 5]);
});

test('48 kHz → 16 kHz: exact 1/3 length, aligned sine peak, preserved energy', () => {
  const input = sine(48000, 48000, 1000); // 1 s of 1 kHz
  const output = resampleTo16k(input, 48000);
  assert.equal(output.length, 16000);
  // A 1 kHz sine at 16 kHz repeats every 16 samples with peaks at 4+16k;
  // the sample right after the first interpolated peak position must be ~1.
  assert.ok(Math.abs(output[4]) > 0.99, `output[4] = ${output[4]}`);
  assert.ok(Math.abs(rms(output) - rms(input)) / rms(input) < 0.02, `rms ${rms(output)} vs ${rms(input)}`);
});

test('44.1 kHz → 16 kHz: fractional ratio resamples without drift', () => {
  const input = sine(44100, 44100, 500); // 1 s of 500 Hz
  const output = resampleTo16k(input, 44100);
  assert.equal(output.length, 16000);
  assert.ok(Math.abs(rms(output) - rms(input)) / rms(input) < 0.03, `rms ${rms(output)} vs ${rms(input)}`);
});

test('16 kHz input returns an equal copy (not the same reference)', () => {
  const input = Float32Array.from([0.1, -0.2, 0.3]);
  const output = resampleTo16k(input, TARGET_SAMPLE_RATE);
  assert.deepEqual([...output], [...input]);
  assert.notEqual(output, input);
});

test('resample edge cases: empty input and invalid rates', () => {
  assert.equal(resampleTo16k(new Float32Array(0), 48000).length, 0);
  assert.throws(() => resampleTo16k(new Float32Array(4), 0), /Invalid sample rate/);
  assert.throws(() => resampleTo16k(new Float32Array(4), NaN), /Invalid sample rate/);
});

test('encodeWav emits a canonical 16-bit mono PCM header', async () => {
  const blob = encodeWav([Float32Array.from([0.5, -0.5])], 16000);
  const view = new DataView(await blob.arrayBuffer());
  const tag = (off) => String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt ');
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(28, true), 32000); // byte rate
  assert.equal(view.getUint16(34, true), 16); // bits
  assert.equal(view.getUint32(40, true), 4); // data chunk size
  // DataView.setInteger truncates 0.5*32767=16383.5 toward zero.
  assert.equal(view.getInt16(44, true), 16383);
  assert.equal(view.getInt16(46, true), -16384); // -0.5 * 0x8000
});

test('encodeWav clamps out-of-range samples and handles empty input', async () => {
  const empty = encodeWav([], 16000);
  assert.equal(empty.size, 0);
  const blob = encodeWav([Float32Array.from([2, -2])], 16000);
  const view = new DataView(await blob.arrayBuffer());
  assert.equal(view.getInt16(44, true), 32767);
  assert.equal(view.getInt16(46, true), -32768);
});
