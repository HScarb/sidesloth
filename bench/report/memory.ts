// pnpm bench:memory — memory and leftover report; M0 measures, it does not gate.
// Each round launches Chromium twice on the same fixture page, without and
// with the extension, and sums the memory of every Chromium process: PSS from
// /proc/<pid>/smaps_rollup on Linux, private bytes on Windows and macOS. With
// the extension it reads the page, highlights a section, then opens and
// closes the side panel 20 times, and compares the page's DOM nodes, event
// listeners and highlights before and after.
// Usage: node bench/report/memory.ts [--rounds 3]
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { type BrowserContext, chromium, type Page } from "@playwright/test";
import { type Launched, launch, root } from "../lib/launch.ts";
import { round } from "../lib/metrics.ts";
import { conversation, seed } from "../lib/seed.ts";
import { commandDuration, issueCommand, openSaved } from "../perf/runtime.ts";

const run = promisify(execFile);

type Chrome = {
  tabs: {
    query(q: { url: string }): Promise<{ id?: number }[]>;
    connect(
      tabId: number,
      options: { name: string; documentId: string },
    ): {
      onMessage: { addListener(fn: (result: unknown) => void): void };
      onDisconnect: { addListener(fn: () => void): void };
      postMessage(value: unknown): void;
    };
  };
  scripting: {
    executeScript(o: {
      target: { tabId: number };
      files: string[];
    }): Promise<{ result?: unknown; documentId?: string }[]>;
  };
};

const args = process.argv.slice(2);
const rounds = Number(args[args.indexOf("--rounds") + 1]) || 3;
const PAGE = "https://fixture.test/zh-long-article";
const CYCLES = 20;
const MB = 1024 * 1024;

async function pids(context: BrowserContext): Promise<number[]> {
  const browser = context.browser();
  if (!browser) throw new Error("missing browser");
  const cdp = await browser.newBrowserCDPSession();
  const info = (await cdp.send("SystemInfo.getProcessInfo")) as { processInfo: { id: number }[] };
  await cdp.detach();
  return info.processInfo.map((p) => p.id);
}

async function processMemory(list: readonly number[]) {
  if (process.platform === "linux") {
    let total = 0;
    for (const pid of list) {
      const file = `/proc/${pid}/smaps_rollup`;
      if (!existsSync(file)) continue;
      const pss = /^Pss:\s+(\d+) kB/m.exec(readFileSync(file, "utf8"));
      total += Number(pss?.[1] ?? 0) * 1024;
    }
    return total;
  }
  if (process.platform === "win32") {
    const { stdout: out } = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `(Get-Process -Id ${list.join(",")} -ErrorAction SilentlyContinue | Measure-Object -Property PrivateMemorySize64 -Sum).Sum`,
      ],
      { encoding: "utf8" },
    );
    return Number(out.trim()) || 0;
  }
  const { stdout: out } = await run("ps", ["-o", "rss=", "-p", list.join(",")], {
    encoding: "utf8",
  });
  return out.split("\n").reduce((n, line) => n + (Number(line.trim()) || 0) * 1024, 0);
}

async function sample(context: BrowserContext) {
  return processMemory(await pids(context));
}

// Do not block Playwright while collecting process memory. A sampled peak is
// a lower bound, especially on Windows where process enumeration is slower.
export async function withPeak<T>(context: BrowserContext, operation: () => Promise<T>) {
  const before = await sample(context);
  let peak = before;
  let done = false;
  const sampling = async () => {
    do {
      peak = Math.max(peak, await sample(context));
      await delay(10);
    } while (!done);
  };
  const [value] = await Promise.all([
    operation().finally(() => {
      done = true;
    }),
    sampling(),
  ]);
  peak = Math.max(peak, await sample(context));
  return { value, peakMB: toMB(peak), increaseMB: toMB(peak - before) };
}

async function chatMemory(x: Launched) {
  const setup = await x.context.newPage();
  await setup.goto(x.panelUrl);
  await seed(setup, conversation(4, null, "agent"), 300);
  const bytes = await setup.evaluate(async () => {
    const estimate = (await navigator.storage.estimate()) as {
      usageDetails?: { indexedDB?: number };
    };
    return estimate.usageDetails?.indexedDB;
  });
  if (!bytes) throw new Error("IndexedDB size unavailable");

  // Stopping a pending approval sends no model request but exercises the
  // actual background get/validate/put/commit path on all 1,000 messages.
  const mixed = conversation(1000, null, "mixed");
  const last = mixed.at(-1);
  if (!last || !("turn" in last.metadata)) throw new Error("missing last Agent turn");
  last.metadata.turn = { status: "waiting" };
  last.parts.push(
    { type: "step-start" },
    {
      type: "tool-read_tab",
      toolCallId: "pending",
      state: "approval-requested",
      input: { tabId: 2 },
      approval: { id: "pending" },
    },
    {
      type: "data-approval",
      data: {
        toolCallId: "pending",
        tabId: 2,
        reason: "grant",
        title: "bench",
        url: "https://fixture.test/zh-short-news",
      },
    },
  );
  await seed(setup, mixed);
  await setup.close();
  const opened = await withPeak(x.context, () => openSaved(x));
  const { panel, openMs } = opened.value;
  await panel.locator('[data-message="waiting"]').waitFor();
  const saved = await withPeak(x.context, async () => {
    await issueCommand(panel, "[data-stop]");
    const ms = await commandDuration(panel);
    await panel.locator('[data-message="stopped"]').waitFor();
    return ms;
  });
  await panel.close();
  return {
    indexedDB300MB: toMB(bytes),
    mixed1000: {
      open: { ms: round(openMs), peakMB: opened.peakMB, increaseMB: opened.increaseMB },
      save: { ms: round(saved.value), peakMB: saved.peakMB, increaseMB: saved.increaseMB },
    },
  };
}

async function pageMetrics(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  await cdp.detach();
  const get = (name: string) => metrics.find((m) => m.name === name)?.value ?? Number.NaN;
  return {
    nodes: get("Nodes"),
    listeners: get("JSEventListeners"),
    jsHeapMB: Math.round((get("JSHeapUsedSize") / MB) * 10) / 10,
    highlights: await page.evaluate(() => CSS.highlights.size),
  };
}

/** The extension renderer's JS heap after a forced GC, read from a fresh panel page in that process. */
async function extensionHeap(context: BrowserContext, panelUrl: string) {
  const probe = await context.newPage();
  await probe.goto(panelUrl);
  await probe.waitForTimeout(200);
  const cdp = await context.newCDPSession(probe);
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("Performance.enable");
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  await cdp.detach();
  await probe.close();
  const get = (name: string) => metrics.find((m) => m.name === name)?.value ?? Number.NaN;
  return {
    jsHeapMB: Math.round((get("JSHeapUsedSize") / MB) * 10) / 10,
    documents: get("Documents"),
  };
}

async function baseline() {
  const context = await chromium.launchPersistentContext("", { channel: "chromium" });
  await context.route("**/*", (route) =>
    route.request().url().startsWith("https://fixture.test/")
      ? route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: readFileSync(join(root, "bench/fixtures/pages/zh-long-article.html")),
        })
      : route.abort(),
  );
  const page = await context.newPage();
  await page.goto(PAGE);
  await page.waitForTimeout(1000);
  const idle = await sample(context);
  await context.close();
  return idle;
}

async function withExtension() {
  const x = await launch(join(root, "apps/extension/.output/chrome-mv3"));
  try {
    const page = await x.context.newPage();
    await page.goto(PAGE);
    await page.waitForTimeout(1000);
    const idle = await sample(x.context);
    const before = await pageMetrics(page);
    await x.triggerAction(page);
    const panel = await x.context.newPage();
    await panel.goto(x.panelUrl);
    await panel.waitForFunction(
      () => performance.getEntriesByName("sidesloth:input-ready").length > 0,
    );
    const peaks = [await sample(x.context)];
    await panel.evaluate(async (url) => {
      const chrome = Reflect.get(globalThis, "chrome") as Chrome;
      const [tab] = await chrome.tabs.query({ url });
      if (!tab?.id) throw new Error("missing page");
      const result = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["/reader.js"],
      });
      const read = result[0]?.result as { doc?: { chunks: { anchor: unknown }[] } } | undefined;
      const anchor = read?.doc?.chunks[3]?.anchor;
      const [injected] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["/highlight.js"],
      });
      const documentId = injected?.documentId;
      if (!anchor || !documentId) throw new Error("missing highlight target");
      const port = chrome.tabs.connect(tab.id, { name: "sidesloth-highlight", documentId });
      const reply = await new Promise<unknown>((resolve, reject) => {
        port.onMessage.addListener(resolve);
        port.onDisconnect.addListener(() => reject(new Error("highlight port closed")));
        port.postMessage(anchor);
      });
      if (reply !== "shown") throw new Error(`highlight failed: ${reply}`);
    }, PAGE);
    peaks.push(await sample(x.context));
    const highlighted = await pageMetrics(page);
    // The toolbar action also opened the real side panel; close it with the tab panel.
    await panel.evaluate(() => {
      const views = (
        Reflect.get(globalThis, "chrome") as { extension: { getViews(): Window[] } }
      ).extension.getViews();
      for (const view of views) if (view !== window) view.close();
    });
    await panel.close();
    const heapBefore = await extensionHeap(x.context, x.panelUrl);
    for (let i = 0; i < CYCLES; i++) {
      const open = await x.context.newPage();
      await open.goto(x.panelUrl);
      await open.waitForFunction(
        () => performance.getEntriesByName("sidesloth:input-ready").length > 0,
      );
      if (i % 5 === 0) peaks.push(await sample(x.context));
      await open.close();
    }
    await page.waitForTimeout(2000);
    const after = await sample(x.context);
    const leftover = await pageMetrics(page);
    const heapAfter = await extensionHeap(x.context, x.panelUrl);
    return {
      chats: await chatMemory(x),
      heap: { beforeCycles: heapBefore, afterCycles: heapAfter },
      idle,
      peak: Math.max(...peaks),
      after,
      before,
      highlighted,
      leftover,
      outside: x.outside.slice(),
    };
  } finally {
    await x.close();
  }
}

const toMB = (bytes: number) => Math.round((bytes / MB) * 10) / 10;
if (import.meta.main) {
  const results = [];
  for (let round = 1; round <= rounds; round++) {
    const base = await baseline();
    const ext = await withExtension();
    const row = {
      round,
      baselineMB: toMB(base),
      extensionIdleMB: toMB(ext.idle),
      extensionPeakMB: toMB(ext.peak),
      afterCyclesMB: toMB(ext.after),
      peakIncreaseMB: toMB(ext.peak - base),
      idleIncreaseMB: toMB(ext.idle - base),
      leftoverVsIdleMB: toMB(ext.after - ext.idle),
      page: { before: ext.before, highlighted: ext.highlighted, afterCycles: ext.leftover },
      extensionHeap: ext.heap,
      chats: ext.chats,
      outside: ext.outside,
    };
    results.push(row);
    console.log(JSON.stringify(row));
  }
  const out = join(root, "bench/results/memory");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, `memory-${Date.now()}.json`),
    JSON.stringify(
      { platform: process.platform, chromium: chromium.executablePath(), results },
      null,
      2,
    ),
  );
}
