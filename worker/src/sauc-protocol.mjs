/**
 * Volcengine SAUC (bigmodel streaming ASR) binary protocol codec + WAV
 * parsing. Pure and dependency-free: the Cloudflare Worker bundles it, and
 * node:test exercises it directly (see test/sauc-protocol.test.mjs).
 *
 * Frame layout (all integers big-endian):
 *   byte 0    0x11 — protocol version 1, header size 1×4 bytes
 *   byte 1    high nibble message type | low nibble type-specific flags
 *   byte 2    high nibble serialization | low nibble compression
 *   byte 3    reserved
 *   [4..8)    int32 sequence number — present when flags are 0b0001/0b0011
 *   then      u32 payload size + payload bytes
 */

export const MESSAGE_TYPE = {
  FULL_CLIENT_REQUEST: 0x01,
  AUDIO_ONLY_REQUEST: 0x02,
  FULL_SERVER_RESPONSE: 0x09,
  ERROR_RESPONSE: 0x0f,
};

export const FLAG = {
  NONE: 0x00,            // no sequence field follows the header
  POSITIVE_SEQ: 0x01,    // header + int32 positive sequence
  LAST_NO_SEQ: 0x02,     // last packet, no sequence field
  NEGATIVE_SEQ: 0x03,    // last packet, header + int32 negative sequence
};

const SERIALIZATION = { NONE: 0x00, JSON: 0x01 };
const COMPRESSION = { NONE: 0x00, GZIP: 0x01 };

const GZIP_NOT_SUPPORTED = 'gzip/deflate are not available in this runtime';

async function gzipBytes(bytes) {
  if (typeof CompressionStream !== 'function') throw new Error(GZIP_NOT_SUPPORTED);
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzipBytes(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error(GZIP_NOT_SUPPORTED);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function assembleFrame(type, flags, serComp, payload, sequence) {
  const body = payload ?? new Uint8Array(0);
  const prefixLength = sequence === null ? 8 : 12;
  const prefix = new Uint8Array(prefixLength);
  const view = new DataView(prefix.buffer);
  prefix[0] = 0x11;
  prefix[1] = ((type & 0x0f) << 4) | (flags & 0x0f);
  prefix[2] = serComp & 0xff;
  prefix[3] = 0x00;
  let offset = 4;
  if (sequence !== null) {
    view.setInt32(offset, sequence, false);
    offset += 4;
  }
  view.setUint32(offset, body.length, false);
  const out = new Uint8Array(prefixLength + body.length);
  out.set(prefix);
  out.set(body, prefixLength);
  return out;
}

/**
 * First frame of a SAUC session: gzip-compressed JSON describing the audio
 * (16 kHz s16le mono PCM) and the recognition request.
 */
export async function buildFullClientRequest({ uid = 'journal-partner', context = '' } = {}) {
  const payload = {
    user: { uid, platform: 'cloudflare-worker' },
    audio: { format: 'pcm', rate: 16000, bits: 16, channel: 1 },
    request: {
      model_name: 'bigmodel',
      enable_punc: true,
      enable_itn: true,
      result_type: 'full',
      ...(context ? { corpus: { context } } : {}),
    },
  };
  const compressed = await gzipBytes(new TextEncoder().encode(JSON.stringify(payload)));
  return assembleFrame(
    MESSAGE_TYPE.FULL_CLIENT_REQUEST, FLAG.NONE,
    (SERIALIZATION.JSON << 4) | COMPRESSION.GZIP, compressed, null,
  );
}

/**
 * Audio packet. Positive sequence while streaming; the final packet repeats
 * the sequence negated (flags 0b0011), carrying the last real audio bytes —
 * mirroring the official demo's closing frame.
 */
export function buildAudioFrame(pcm, sequence, last = false) {
  return assembleFrame(
    MESSAGE_TYPE.AUDIO_ONLY_REQUEST,
    last ? FLAG.NEGATIVE_SEQ : FLAG.POSITIVE_SEQ,
    (SERIALIZATION.NONE << 4) | COMPRESSION.NONE,
    pcm,
    last ? -sequence : sequence,
  );
}

/**
 * Parse one server frame (each WebSocket message carries exactly one).
 * FULL_SERVER_RESPONSE → { type, sequence, json }; ERROR_RESPONSE →
 * { type, code, message }.
 */
export async function parseServerResponse(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 4) throw new Error('SAUC frame too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== 0x11) throw new Error(`SAUC: unexpected protocol byte 0x${view.getUint8(0).toString(16)}`);
  const type = view.getUint8(1) >> 4;
  const flags = view.getUint8(1) & 0x0f;
  const compression = view.getUint8(2) & 0x0f;
  let offset = 4;
  let sequence = null;
  if (flags === FLAG.POSITIVE_SEQ || flags === FLAG.NEGATIVE_SEQ) {
    sequence = view.getInt32(offset, false);
    offset += 4;
  }
  if (type === MESSAGE_TYPE.ERROR_RESPONSE) {
    const code = view.getInt32(offset, false);
    const size = view.getUint32(offset + 4, false);
    const message = new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + size));
    return { type, sequence, code, message };
  }
  const size = view.getUint32(offset, false);
  offset += 4;
  let payload = bytes.subarray(offset, offset + size);
  if (compression === COMPRESSION.GZIP) payload = await gunzipBytes(payload);
  return { type, sequence, json: JSON.parse(new TextDecoder().decode(payload)) };
}

/**
 * Extract raw PCM bytes from a canonical 16-bit PCM WAV buffer, enforcing
 * the SAUC requirements (16 kHz / mono / 16 bits). Walks the chunk list
 * instead of assuming a fixed header size, so LIST/fact chunks are fine.
 */
export function extractPcmS16leMono16k(bytes) {
  const tag = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.byteLength < 44 || tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WAVE') {
    throw new Error('Only WAV audio is supported — the worker cannot decode compressed containers (m4a/webm/mp3).');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      format = {
        codec: view.getUint16(offset + 8, true),
        channels: view.getUint16(offset + 10, true),
        sampleRate: view.getUint32(offset + 12, true),
        bits: view.getUint16(offset + 22, true),
      };
    } else if (id === 'data') {
      data = bytes.subarray(offset + 8, Math.min(offset + 8 + size, bytes.byteLength));
    }
    offset += 8 + size + (size % 2); // odd-sized chunks carry a pad byte
  }
  if (!format || !data) throw new Error('Malformed WAV: missing fmt/data chunk.');
  if (format.codec !== 1) throw new Error(`Only uncompressed PCM WAV is supported (codec ${format.codec}).`);
  if (format.channels !== 1) throw new Error(`Only mono WAV is supported (${format.channels} channels).`);
  if (format.bits !== 16) throw new Error(`Only 16-bit WAV is supported (${format.bits}-bit).`);
  if (format.sampleRate !== 16000) throw new Error(`Only 16 kHz WAV is supported (got ${format.sampleRate} Hz) — update the journal-partner plugin.`);
  if (data.length === 0) throw new Error('WAV carries no audio data.');
  return data;
}
