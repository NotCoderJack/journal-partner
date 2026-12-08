/**
 * Realtime dictation orchestration — the async heart of the recording
 * pipeline, extracted from capture-view so it can be executed (and smoke
 * tested) headlessly. Framework-free: platform code injects a `DictationSink`
 * (editor insertion + network client) and drives `submit()` / `drain()`.
 *
 * Semantics:
 *  - Segment uploads run IN PARALLEL (each starts on submit).
 *  - Text insertion is serialized through an OrderedCompletionQueue so
 *    sentences land in the editor in spoken order even when uploads settle
 *    out of order.
 *  - A hard per-segment timeout cancels hung requests: interaction never
 *    blocks on transcription; a cancelled segment is dropped silently.
 *  - The first failed segment per session surfaces one error notification.
 */
import { TARGET_SAMPLE_RATE, encodeWav, mergeFrames, resampleTo16k } from './audio-resample';
import { OrderedCompletionQueue } from './ordered-queue';

export interface DictationSink {
  /** Upload one 16 kHz WAV segment; resolves with transcript text, throws on failure. */
  transcribe(wav: Blob, prompt: string): Promise<string>;
  /** Append a finalized sentence into the editor (called in spoken order). */
  append(text: string): void;
  /** True once the editor/session is gone — pending insertions become no-ops. */
  isDisposed(): boolean;
  /** Called once per session with the first failed segment's reason. */
  onError?(message: string): void;
}

export interface VoiceDictationOptions {
  /** Per-segment upload timeout. Default 12000ms. */
  segmentTimeoutMs?: number;
  /** WAV payloads smaller than this many bytes are skipped. Default 4000. */
  minSegmentBytes?: number;
}

export class VoiceDictation {
  private queue = new OrderedCompletionQueue();
  private inFlight = new Set<Promise<void>>();
  private tail = ''; // trailing completed transcript → prompt context
  private errorNotified = false;
  private readonly segmentTimeoutMs: number;
  private readonly minSegmentBytes: number;

  constructor(private sink: DictationSink, options: VoiceDictationOptions = {}) {
    this.segmentTimeoutMs = options.segmentTimeoutMs ?? 12000;
    this.minSegmentBytes = options.minSegmentBytes ?? 4000;
  }

  /** Trailing completed transcript (used as the next segment's prompt). */
  get promptTail(): string {
    return this.tail.slice(-64);
  }

  submit(frames: Float32Array[], sourceRate: number): void {
    const network = (async (): Promise<string> => {
      // SAUC-compatible endpoints accept 16 kHz PCM only; OpenAI-compatible
      // endpoints accept it just as well.
      const wav = encodeWav([resampleTo16k(mergeFrames(frames), sourceRate)], TARGET_SAMPLE_RATE);
      if (wav.size < this.minSegmentBytes) return ''; // too short → unstable transcript, skip
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return (await Promise.race([
          this.sink.transcribe(wav, this.tail.slice(-64)),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('STT segment timed out')), this.segmentTimeoutMs);
          }),
        ])).trim();
      } catch (err) {
        if (!this.errorNotified) {
          this.errorNotified = true;
          this.sink.onError?.(err instanceof Error ? err.message : String(err));
        }
        return '';
      } finally {
        clearTimeout(timer);
      }
    })();
    const tracked = network.then((text) => this.queue.run(async () => {
      if (this.sink.isDisposed() || text.length === 0) return;
      this.sink.append(text);
      this.tail = (this.tail + text).slice(-256);
    }));
    this.inFlight.add(tracked);
    void tracked.catch(() => {}).finally(() => this.inFlight.delete(tracked));
  }

  /** Resolve when every submitted segment has been inserted (or cancelled). */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.inFlight]);
  }
}
