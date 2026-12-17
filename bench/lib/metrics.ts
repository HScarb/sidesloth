// Percentiles and the in-page observers the bench reads back.
import type { Page } from "@playwright/test";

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
 * set to 16ms explicitly.
 */
export function observe(page: Page) {
  return page.evaluate(() => {
    const tasks: { start: number; duration: number }[] = [];
    const events: { id: number; name: string; duration: number }[] = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceEventTiming[]) {
        if (e.interactionId)
          events.push({ id: e.interactionId, name: e.name, duration: e.duration });
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true } as PerformanceObserverInit);
    Reflect.set(window, "__bench", { tasks, events });
  });
}

export function collected(page: Page) {
  return page.evaluate(() => {
    const bench = Reflect.get(window, "__bench") as {
      tasks: { start: number; duration: number }[];
      events: { id: number; name: string; duration: number }[];
    };
    const byInteraction = new Map<number, number>();
    for (const e of bench.events) {
      byInteraction.set(e.id, Math.max(byInteraction.get(e.id) ?? 0, e.duration));
    }
    return { tasks: bench.tasks.slice(), interactions: [...byInteraction.values()] };
  });
}

export const longTasks = (tasks: readonly Task[], since = 0) =>
  tasks.filter((t) => t.start + t.duration >= since && t.duration > 50);
