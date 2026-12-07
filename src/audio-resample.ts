/**
 * PCM helpers for the voice-capture pipeline.
 *
 * Kept framework-free (no Obsidian imports) so the node tests can bundle and
 * exercise them headlessly, mirroring image-flow.ts / card-layout.ts.
 */

/** Volcengine SAUC accepts 16 kHz s16le mono only — everything is converted. */
export const TARGET_SAMPLE_RATE = 16000;

/** Concatenate captured Float32 frames into one continuous buffer. */
export function mergeFrames(frames: Float32Array[]): Float32Array {
  const total = frames.reduce((sum, f) => sum + f.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

/**
 * Resample mono Float32 PCM to 16 kHz via linear interpolation — good enough
 * for ASR (the models are far more tolerant than human ears), and dependency
 * free. Returns a copy when the input is already at the target rate.
 */
export function resampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (!Number.isFinite(sourceRate) || sourceRate <= 0) {
    throw new Error(`Invalid sample rate: ${sourceRate}`);
  }
  if (input.length === 0) return new Float32Array(0);
  if (sourceRate === TARGET_SAMPLE_RATE) return input.slice();
  const outLength = Math.max(1, Math.round(input.length * TARGET_SAMPLE_RATE / sourceRate));
  const out = new Float32Array(outLength);
  const step = sourceRate / TARGET_SAMPLE_RATE;
  for (let i = 0; i < outLength; i++) {
    const pos = i * step;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx];
    // The last output sample can map just past the end of the input.
    const b = idx + 1 < input.length ? input[idx + 1] : a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Encode Float32 frames into a standalone 16-bit PCM mono WAV blob —
 * independently decodable, so every chunk transcribes on its own.
 */
export function encodeWav(frames: Float32Array[], sampleRate: number): Blob {
  const total = frames.reduce((n, f) => n + f.length, 0);
  if (total === 0) return new Blob([], { type: 'audio/wav' });
  const buffer = new ArrayBuffer(44 + total * 2);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + total * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);          // PCM
  view.setUint16(22, 1, true);          // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, total * 2, true);
  let off = 44;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      let s = Math.max(-1, Math.min(1, frame[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
