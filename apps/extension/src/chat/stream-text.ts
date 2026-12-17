// Collects streamed text and writes it at most once per animation frame, so a
// fast stream never re-renders the panel more often than it can paint.
export type Frames = {
  request: (callback: () => void) => number;
  cancel: (handle: number) => void;
};

export const animationFrames: Frames = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export function createFrameBuffer(
  write: (chunk: string) => void,
  frames: Frames = animationFrames,
) {
  let pending = "";
  let handle = 0;
  const flush = () => {
    if (handle) frames.cancel(handle);
    handle = 0;
    const chunk = pending;
    pending = "";
    if (chunk) write(chunk);
  };
  return {
    push(chunk: string) {
      pending += chunk;
      if (!handle) {
        handle = frames.request(() => {
          handle = 0;
          flush();
        });
      }
    },
    flush,
    /** Drops anything not yet written. */
    stop() {
      if (handle) frames.cancel(handle);
      handle = 0;
      pending = "";
    },
  };
}
