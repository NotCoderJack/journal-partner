/**
 * Serializes async tasks in submission order while allowing their inner work
 * (e.g. network requests) to overlap. Used by the realtime transcription
 * pipeline: segment uploads fire in parallel, but their text insertions must
 * land in spoken order.
 *
 * Implementation note: the previous chain link is CAPTURED AT SUBMISSION
 * TIME. Reading the tail lazily at completion time would make a task await
 * its own promise (self-deadlock) — this exact bug shipped once and wedged
 * the whole insertion chain; test/ordered-queue.test.mjs guards it.
 */
export class OrderedCompletionQueue {
  private tail: Promise<void> = Promise.resolve();

  /**
   * Run `task` only after every previously queued task has settled. The
   * returned promise carries the task's result (or its error); the internal
   * chain always continues, so one failing task never blocks later ones.
   */
  run<T>(task: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    const result = (async () => {
      await prev.catch(() => {});
      return task();
    })();
    this.tail = result.then((): void => undefined, (): void => undefined);
    return result;
  }
}
