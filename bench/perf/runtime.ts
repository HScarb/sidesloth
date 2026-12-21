// Report-only timings. Stop the worker before the action and before the first
// command, so the cost of evaluating the background bundle isn't hidden.
import type { Page } from "@playwright/test";
import { WARMUP } from "../gates.ts";
import type { Launched } from "../lib/launch.ts";
import { collected, longTasks, median, observe, p95, round } from "../lib/metrics.ts";
import { conversation, seed } from "../lib/seed.ts";

const summary = (times: number[]) => ({ p95Ms: round(p95(times)), medianMs: round(median(times)) });

async function stopWorker(x: Launched, page: Page) {
  const session = await x.context.newCDPSession(page);
  await session.send("ServiceWorker.enable");
  await session.send("ServiceWorker.stopAllWorkers");
  await session.detach();
  const { targetInfos } = await x.cdp.send("Target.getTargets");
  if (targetInfos.some((t) => t.type === "service_worker" && t.url.includes(x.extensionId))) {
    throw new Error("extension worker still running");
  }
}

type Views = { extension: { getViews(): Window[] } };

export async function toolbar(x: Launched, runs: number) {
  const helper = await x.context.newPage();
  await helper.goto(x.panelUrl);
  const fixture = await x.context.newPage();
  await fixture.goto("https://fixture.test/zh-long-article");
  const times: number[] = [];
  for (let i = 0; i < WARMUP + runs; i++) {
    await stopWorker(x, fixture);
    const start = await x.triggerAction(fixture);
    const ready = await helper.waitForFunction(() => {
      const views = (Reflect.get(globalThis, "chrome") as Views).extension.getViews();
      const panel = views.find((view) => view !== window);
      const mark = panel?.performance.getEntriesByName("sidesloth:input-ready")[0];
      if (!panel || !mark) return;
      const at = panel.performance.timeOrigin + mark.startTime;
      panel.close();
      return at;
    });
    const ms = Number(await ready.jsonValue()) - start;
    if (ms <= 0) throw new Error("toolbar did not open a fresh panel");
    if (i >= WARMUP) times.push(ms);
    await helper.waitForFunction(
      () => (Reflect.get(globalThis, "chrome") as Views).extension.getViews().length === 1,
    );
  }
  await fixture.close();
  await helper.close();
  return summary(times);
}

// Measure navigation until both input and the restored messages are ready,
// separately from the existing navigation-to-input gate.
export async function openSaved(x: Launched) {
  const panel = await x.context.newPage();
  await panel.goto(x.panelUrl);
  const restored = await panel.waitForFunction(() => {
    const ready = performance.getEntriesByName("sidesloth:input-ready")[0];
    if (
      ready &&
      document.querySelectorAll("[data-role]").length === 50 &&
      document.querySelectorAll("[data-steps=work]").length === 25
    ) {
      return { inputMs: ready.startTime, openMs: performance.now() };
    }
  });
  const timing = await restored.jsonValue();
  if (!timing) throw new Error("agent messages did not load");
  await observe(panel);
  await panel.waitForTimeout(100);
  const tasks = longTasks((await collected(panel)).tasks).length;
  return { ...timing, tasks, panel };
}

export function issueCommand(panel: Page, selector: string) {
  return panel.evaluate((selector) => {
    // Observe the real @webext-core/messaging callback, not a synthetic ping.
    type Runtime = {
      sendMessage(message: unknown, callback: (reply: { res?: { ok: boolean } }) => void): void;
    };
    const runtime = (Reflect.get(globalThis, "chrome") as { runtime: Runtime }).runtime;
    const send = runtime.sendMessage.bind(runtime);
    runtime.sendMessage = (message, callback) => {
      runtime.sendMessage = send;
      const start = performance.now();
      send(message, (reply) => {
        if (reply?.res?.ok) performance.measure("bench:command", { start });
        callback(reply);
      });
    };
    const start = performance.now();
    document.querySelector<HTMLButtonElement>(selector)?.click();
    return start;
  }, selector);
}

export async function commandDuration(panel: Page) {
  await panel.waitForFunction(() => performance.getEntriesByName("bench:command").length > 0);
  return panel.evaluate(
    () => performance.getEntriesByName("bench:command")[0]?.duration ?? Number.NaN,
  );
}

async function history(x: Launched, runs: number) {
  const setup = await x.context.newPage();
  await setup.goto(x.panelUrl);
  const newest = await seed(setup, conversation(4, null, "agent"), 300);
  await setup.close();
  const times: number[] = [];
  const commands: number[] = [];
  let tasks = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    const panel = await x.context.newPage();
    await panel.goto(x.panelUrl);
    await panel.locator("[data-history]").waitFor();
    await observe(panel);
    await stopWorker(x, panel);
    const since = await issueCommand(panel, "[data-history]");
    const loaded = await panel.waitForFunction((id) => {
      if (document.querySelector(`[data-conversation="${id}"]`)) return performance.now();
    }, newest);
    const duration = await commandDuration(panel);
    await panel.waitForTimeout(100);
    if (i >= WARMUP) {
      times.push(Number(await loaded.jsonValue()) - since);
      commands.push(duration);
      tasks += longTasks((await collected(panel)).tasks, since).length;
    }
    await panel.close();
  }
  return { history300: { ...summary(times), longTasks: tasks }, firstCommand: summary(commands) };
}

export async function runtime(x: Launched, runs: number) {
  const action = await toolbar(x, runs);
  const list = await history(x, runs);
  const setup = await x.context.newPage();
  await setup.goto(x.panelUrl);
  await seed(setup, conversation(50, null, "agent"));
  await setup.close();
  const input: number[] = [];
  const open: number[] = [];
  let tasks = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    const result = await openSaved(x);
    await result.panel.close();
    if (i < WARMUP) continue;
    input.push(result.inputMs);
    open.push(result.openMs);
    tasks += result.tasks;
  }
  return {
    toolbar: action,
    ...list,
    agentChat: { input: summary(input), open: summary(open), longTasks: tasks },
  };
}
