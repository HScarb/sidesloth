// Waiting entries hold only a permit request, never a copy of a page. In-flight
// batches keep their slots when the reader lowers the limit.
export function createQueue() {
  const waiting = new Set<() => void>();
  let limit = 0;
  let running = 0;
  function pump() {
    for (const next of waiting) {
      if (running >= limit) break;
      waiting.delete(next);
      running++;
      next();
    }
  }
  return {
    resize(width: number) {
      limit = width;
      pump();
    },
    acquire(signal: AbortSignal, start: () => void) {
      if (signal.aborted) return;
      waiting.add(start);
      signal.addEventListener(
        "abort",
        () => {
          if (!waiting.delete(start)) running--;
          pump();
        },
        { once: true },
      );
      pump();
    },
  };
}
