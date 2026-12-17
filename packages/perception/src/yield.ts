// Page-side work gives the main thread back about every 4ms so a long read
// does not block input. scheduler.yield exists from Chrome 129; older
// browsers (down to the 116 floor) fall back to a zero-delay timer.
type Scheduler = { yield?: () => Promise<void> };

export function yieldToPage(): Promise<void> {
  const scheduler = Reflect.get(globalThis, "scheduler") as Scheduler | undefined;
  if (typeof scheduler?.yield === "function") return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function createSlicer(sliceMs = 4) {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < sliceMs) return;
    await yieldToPage();
    start = performance.now();
  };
}
