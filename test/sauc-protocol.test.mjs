import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  FLAG,
  MESSAGE_TYPE,
  buildAudioFrame,
  buildFullClientRequest,
  extractPcmS16leMono16k,
  parseServerResponse,
} from '../worker/src/sauc-protocol.mjs';

function makeWav({ sampleRate = 16000, channels = 1, bits = 16, codec = 1, samples = [100, -200, 3000], extraListChunk = false } = {}) {
  const chunks = [];
  if (extraListChunk) {
    // Even-sized body: real WAV files pad odd chunks, which the fixture
    // writer here does not emulate.
    const listBody = Buffer.from('INFOhello!', 'ascii');
    const head = Buffer.alloc(8);
    head.write('LIST', 0, 'ascii');
    head.writeUInt32LE(listBody.length, 4);
    chunks.push(head, listBody);
  }
  const pcm = Buffer.alloc(samples.length * (bits / 8));
  samples.forEach((s, i) => (bits === 16 ? pcm.writeInt16LE(s, i * 2) : pcm.writeUInt8(s & 0xff, i)));
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(codec, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * channels * (bits / 8), 8);
  fmt.writeUInt16LE(channels * (bits / 8), 12);
  fmt.writeUInt16LE(bits, 14);
  const fmtHead = Buffer.alloc(8);
  fmtHead.write('fmt ', 0, 'ascii');
  fmtHead.writeUInt32LE(fmt.length, 4);
  chunks.push(fmtHead, fmt);
  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'ascii');
  dataHead.writeUInt32LE(pcm.length, 4);
  chunks.push(dataHead, pcm);
  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WAVE', 8, 'ascii');
  return new Uint8Array(Buffer.concat([riff, body]));
}

function serverResponseFrame(json, sequence = 42) {
  const payload = gzipSync(Buffer.from(JSON.stringify(json)));
  const frame = Buffer.alloc(12 + payload.length);
  frame[0] = 0x11;
  frame[1] = (MESSAGE_TYPE.FULL_SERVER_RESPONSE << 4) | FLAG.POSITIVE_SEQ;
  frame[2] = 0x11; // JSON + gzip, mirroring the request side
  frame.writeUInt32BE(sequence, 4);
  frame.writeUInt32BE(payload.length, 8);
  Buffer.from(payload).copy(frame, 12);
  return new Uint8Array(frame);
}

function errorFrame(code, message, sequence = 1) {
  const body = Buffer.from(message, 'utf8');
  const frame = Buffer.alloc(16 + body.length);
  frame[0] = 0x11;
  frame[1] = (MESSAGE_TYPE.ERROR_RESPONSE << 4) | FLAG.POSITIVE_SEQ;
  frame.writeUInt32BE(sequence, 4);
  frame.writeInt32BE(code, 8);
  frame.writeUInt32BE(body.length, 12);
  Buffer.from(body).copy(frame, 16);
  return new Uint8Array(frame);
}

test('full client request: header bytes, gzip JSON payload, SAUC audio spec', async () => {
  const frame = await buildFullClientRequest({ context: '昨天聊到杭州' });
  const view = new DataView(frame.buffer);
  assert.equal(frame[0], 0x11);
  assert.equal(frame[1], (MESSAGE_TYPE.FULL_CLIENT_REQUEST << 4) | FLAG.NONE);
  assert.equal(frame[2], 0x11); // JSON serialization + gzip
  assert.equal(frame[3], 0x00);
  const size = view.getUint32(4, false);
  assert.equal(size, frame.length - 8);
  const payload = JSON.parse(gunzipSync(Buffer.from(frame.subarray(8))).toString('utf8'));
  assert.equal(payload.audio.format, 'pcm');
  assert.equal(payload.audio.rate, 16000);
  assert.equal(payload.audio.bits, 16);
  assert.equal(payload.audio.channel, 1);
  assert.equal(payload.request.model_name, 'bigmodel');
  assert.equal(payload.request.result_type, 'full');
  assert.equal(payload.request.enable_punc, true);
  assert.equal(payload.request.corpus.context, '昨天聊到杭州');
});

test('full client request omits corpus when no context', async () => {
  const frame = await buildFullClientRequest();
  const payload = JSON.parse(gunzipSync(Buffer.from(frame.subarray(8))).toString('utf8'));
  assert.equal(payload.request.corpus, undefined);
  assert.ok(payload.user.uid.length > 0);
});

test('audio frame: positive sequence header, raw payload copy', () => {
  const pcm = new Uint8Array([1, 2, 3, 4]);
  const frame = buildAudioFrame(pcm, 7);
  assert.equal(frame[0], 0x11);
  assert.equal(frame[1], (MESSAGE_TYPE.AUDIO_ONLY_REQUEST << 4) | FLAG.POSITIVE_SEQ);
  assert.equal(frame[2], 0x00); // no serialization, no compression
  const view = new DataView(frame.buffer);
  assert.equal(view.getInt32(4, false), 7);
  assert.equal(view.getUint32(8, false), 4);
  assert.deepEqual([...frame.subarray(12)], [1, 2, 3, 4]);
  // Mutating the source must not corrupt the frame.
  pcm[0] = 99;
  assert.equal(frame[12], 1);
});

test('audio frame: last packet negates the sequence number', () => {
  const frame = buildAudioFrame(new Uint8Array([9, 9]), 12, true);
  assert.equal(frame[1], (MESSAGE_TYPE.AUDIO_ONLY_REQUEST << 4) | FLAG.NEGATIVE_SEQ);
  const view = new DataView(frame.buffer);
  assert.equal(view.getInt32(4, false), -12);
});

test('parse full server response (gzip JSON)', async () => {
  const parsed = await parseServerResponse(serverResponseFrame({ result: { text: '你好世界' } }, 42));
  assert.equal(parsed.type, MESSAGE_TYPE.FULL_SERVER_RESPONSE);
  assert.equal(parsed.sequence, 42);
  assert.equal(parsed.json.result.text, '你好世界');
});

test('parse error response carries code and message', async () => {
  const parsed = await parseServerResponse(errorFrame(45000001, 'invalid request'));
  assert.equal(parsed.type, MESSAGE_TYPE.ERROR_RESPONSE);
  assert.equal(parsed.code, 45000001);
  assert.equal(parsed.message, 'invalid request');
});

test('parse rejects frames with a foreign protocol byte', async () => {
  const bad = new Uint8Array([0x22, 0x10, 0x00, 0x00, 0, 0, 0, 0]);
  await assert.rejects(() => parseServerResponse(bad), /protocol byte/);
});

test('extract PCM from canonical 16k mono 16-bit WAV', () => {
  const pcm = extractPcmS16leMono16k(makeWav());
  // Unsigned bytes of the little-endian samples 100 / -200 / 3000.
  assert.deepEqual([...pcm], [100, 0, 56, 255, 184, 11]);
});

test('extract PCM tolerates a LIST chunk before fmt/data', () => {
  const pcm = extractPcmS16leMono16k(makeWav({ extraListChunk: true }));
  assert.equal(pcm.length, 6);
});

test('extract rejects non-16k / stereo / non-16bit / non-PCM / non-WAV', () => {
  assert.throws(() => extractPcmS16leMono16k(makeWav({ sampleRate: 48000 })), /16 kHz/);
  assert.throws(() => extractPcmS16leMono16k(makeWav({ channels: 2 })), /mono/);
  assert.throws(() => extractPcmS16leMono16k(makeWav({ bits: 8 })), /16-bit/);
  assert.throws(() => extractPcmS16leMono16k(makeWav({ codec: 3 })), /PCM/);
  assert.throws(() => extractPcmS16leMono16k(new Uint8Array([1, 2, 3, 4])), /WAV/);
  assert.throws(() => extractPcmS16leMono16k(makeWav({ samples: [] })), /no audio data/);
});
