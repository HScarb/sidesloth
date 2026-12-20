// Percentiles and the in-page observers the bench reads back.
import type { Page } from "@playwright/test";
import { TYPED } from "../gates.ts";

export const p95 = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? Number.NaN;
};
export const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};
export const round = (value: number) => Math.round(value * 10) / 10;

export type Task = { start: number; duration: number };

/**
 * Starts collecting long tasks and Event Timing entries in the page. Event
 * Timing's default threshold (104ms) would hide 50 to 104ms inputs, so it is
 * set to 16ms explicitly. Entries under 16ms are not reported at all, so the
 * typed characters and clicks that reached the page are counted separately:
 * an empty sample means "all fast" only when the input actually arrived.
 * Characters are counted by input event, since Playwright inserts non-ASCII
 * text without key events.
 */
export function observe(page: Page) {
  return page.evaluate(() => {
    const tasks: { start: number; duration: number }[] = [];
    const events: { id: number; name: string; duration: number }[] = [];
    const arrived = { typed: 0, clicks: 0 };
    addEventListener("input", () => arrived.typed++, true);
    addEventListener("pointerdown", () => arrived.clicks++, true);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceEventTiming[]) {
        if (e.interactionId)
          events.push({ id: e.interactionId, name: e.name, duration: e.duration });
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true } as PerformanceObserverInit);
    Reflect.set(window, "__bench", { tasks, events, arrived });
  });
}

export function collected(page: Page) {
  return page.evaluate(() => {
    const bench = Reflect.get(window, "__bench") as {
      tasks: { start: number; duration: number }[];
      events: { id: number; name: string; duration: number }[];
      arrived: { typed: number; clicks: number };
    };
    const byInteraction = new Map<number, { key: boolean; duration: number }>();
    for (const e of bench.events) {
      const seen = byInteraction.get(e.id);
      byInteraction.set(e.id, {
        key: (seen?.key ?? false) || e.name.startsWith("key"),
        duration: Math.max(seen?.duration ?? 0, e.duration),
      });
    }
    const all = [...byInteraction.values()];
    return {
      tasks: bench.tasks.slice(),
      keys: all.filter((i) => i.key).map((i) => i.duration),
      clicks: all.filter((i) => !i.key).map((i) => i.duration),
      arrived: { ...bench.arrived },
    };
  });
}

export const longTasks = (tasks: readonly Task[], since = 0) =>
  tasks.filter((t) => t.start + t.duration >= since && t.duration > 50);

/** Event Timing reports nothing under this many milliseconds. */
export const EVENT_THRESHOLD_MS = 16;

/**
 * P95 of the reported interactions. With none reported it is the threshold
 * (every input was faster) if the input arrived, and NaN (not measured, a
 * failed gate) if it did not.
 */
export function interactionP95(reported: readonly number[], arrived: number, expected: number) {
  if (arrived < expected) return Number.NaN;
  return reported.length ? p95(reported) : EVENT_THRESHOLD_MS;
}

export async function typeAndMeasure(page: Page, name: string) {
  await observe(page);
  const box = page.locator("textarea");
  await box.click();
  await page.keyboard.type(
    "这是一段用于测量输入延迟的文字abcdefghijklmnopqrstuvwxyz0123456789".slice(0, TYPED),
    {
      delay: 40,
    },
  );
  await page.waitForTimeout(500);
  const { tasks, keys, clicks, arrived } = await collected(page);
  return {
    scenario: name,
    typed: arrived.typed,
    keysReported: keys.length,
    // The gate pools the focusing click with the key presses, as it always has.
    p95Ms: round(interactionP95([...keys, ...clicks], arrived.typed, TYPED)),
    keyP95Ms: round(interactionP95(keys, arrived.typed, TYPED)),
    clickMs: round(interactionP95(clicks, arrived.clicks, 1)),
    maxMs: round(Math.max(0, ...keys, ...clicks)),
    longTasks: longTasks(tasks).length,
  };
}
