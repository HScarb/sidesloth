// node bench/recording.ts after pnpm build. Report only; no changes to the perf gates.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, type Page, type Worker } from "@playwright/test";
import { providerSettings, storeModels } from "../apps/extension/e2e/models.ts";
import { clickPanel, closePanel, panelValues } from "../apps/extension/e2e/panel.ts";
import { gallery } from "../apps/extension/e2e/recording/gallery.ts";
import { root } from "./lib/launch.ts";
import { collected, longTasks, observe, round } from "./lib/metrics.ts";
import { withPeak } from "./report/memory.ts";

type EventSource = { hasListeners(): boolean };
declare const chrome: {
  tabs: Record<string, EventSource> & { query(q: { url: string }): Promise<{ id?: number }[]> };
  sidePanel: { open(q: { tabId: number }): Promise<void> };
  action: { getBadgeText(q: object): Promise<string> };
  webRequest: Record<string, EventSource>;
  permissions: { onRemoved: EventSource };
};

const extension = join(root, "apps/extension/.output/chrome-mv3");
const cases = { large: 16, slow: 4, concurrent: 64 };
type Mode = "off" | "manual" | "agent";

function listeners(worker: Worker) {
  return worker.evaluate(() => {
    const events = [
      "onBeforeRequest",
      "onSendHeaders",
      "onBeforeRedirect",
      "onCompleted",
      "onErrorOccurred",
    ];
    const guards = ["onActivated", "onUpdated", "onRemoved", "onReplaced", "onDetached"];
    return {
      network: events.filter((event) => chrome.webRequest[event]?.hasListeners()),
      tabs: guards.filter((event) => chrome.tabs[event]?.hasListeners()),
      permissions: chrome.permissions.onRemoved.hasListeners(),
    };
  });
}

// Compare both stores, including edits to an existing record, not just the history count.
function archive(worker: Worker): Promise<{ id: string; rows: unknown[] }[]> {
  return worker.evaluate(async () => {
    function read<T>(request: IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
    const db = await read(indexedDB.open("sidesloth"));
    try {
      const tx = db.transaction(["recordings", "recordingRows"]);
      const [headers, keys, rows] = await Promise.all([
        read(tx.objectStore("recordings").getAll()),
        read(tx.objectStore("recordingRows").getAllKeys()),
        read(tx.objectStore("recordingRows").getAll()),
      ]);
      if (headers.length !== rows.length || headers.some((h, i) => h.id !== keys[i]))
        throw new Error("Orphaned recording data");
      return headers.map((header, i) => ({ ...header, rows: rows[i] }));
    } finally {
      db.close();
    }
  });
}

async function cycles(panel: Page, page: Page, worker: Worker) {
  await expect
    .poll(() =>
      worker.evaluate(
        async () => (await indexedDB.databases()).find((db) => db.name === "sidesloth")?.version,
      ),
    )
    .toBe(4);
  expect(await archive(worker)).toEqual([]);
  const idle = await listeners(worker);
  for (let i = 0; i < 20; i++) {
    await panel.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      if (!tab?.id) throw new Error("Missing gallery");
      await chrome.sidePanel.open({ tabId: tab.id });
    }, page.url());
    await expect.poll(() => panelValues(panel, "[data-record]")).toHaveLength(1);
    await clickPanel(panel, "[data-record]");
    await expect.poll(() => panelValues(panel, "[data-reload]:checked")).toHaveLength(1);
    await clickPanel(panel, "[data-preset=detailed]");
    await clickPanel(panel, "[data-schema-consent]");
    await clickPanel(panel, "[data-reload]");
    await clickPanel(panel, "[data-record-start]");
    await expect.poll(() => panelValues(panel, "[data-record-live]")).toHaveLength(1);
    expect((await listeners(worker)).network).toHaveLength(5);
    // Force a late network event after the actual panel (and its port) has gone.
    const pending = await page.evaluateHandle(() => fetch("/api/list?stream"));
    await expect
      .poll(() => panelValues(panel, "[data-record-live]"))
      .toEqual([expect.stringContaining("· 1 ·")]);
    await closePanel(panel);
    await expect.poll(() => listeners(worker)).toEqual(idle);
    await pending.evaluate((response) => response.body?.cancel());
    await pending.dispose();
    await page.evaluate(async () => (await fetch("/api/list?page=2")).json());
    expect(await archive(worker)).toEqual([]);
  }
  console.log(JSON.stringify({ cycles: 20, networkListeners: 0, unexpectedWrites: 0 }));
}

async function measure(page: Page, mode: Mode, workload: string, count: number) {
  const hits = site.hits.length;
  const { value, peakMB, increaseMB } = await withPeak(page.context(), () =>
    page.evaluate(
      async ({ workload, count }) => {
        const start = performance.now();
        async function read(index: number) {
          const response = await fetch(`/api/list/${index}?large`);
          if (!response.ok || !response.body) throw new Error("Missing response");
          if (workload !== "slow") return (await response.arrayBuffer()).byteLength;
          const reader = response.body.getReader({ mode: "byob" });
          let bytes = 0;
          while (true) {
            const chunk = await reader.read(new Uint8Array(32 * 1024));
            if (chunk.done) return bytes;
            bytes += chunk.value.byteLength;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }
        const responses: number[] = [];
        if (workload === "concurrent")
          responses.push(...(await Promise.all(Array.from({ length: count }, (_, i) => read(i)))));
        else for (let i = 0; i < count; i++) responses.push(await read(i));
        if (responses.some((n) => n <= 512 * 1024)) throw new Error("Truncated gallery response");
        return { start, ms: performance.now() - start };
      },
      { workload, count },
    ),
  );
  expect(peakMB).toBeGreaterThan(increaseMB);
  expect(site.hits.length - hits).toBe(count);
  const tasks = longTasks((await collected(page)).tasks, value.start);
  console.log(
    JSON.stringify({
      mode,
      workload,
      count,
      ms: round(value.ms),
      peakMB,
      increaseMB,
      longTasks: tasks.length,
      maxTaskMs: Math.max(0, ...tasks.map((t) => t.duration)),
    }),
  );
}

const profile = mkdtempSync(join(tmpdir(), "sidesloth-recording-"));
const site = await gallery();
const errors: string[] = [];
async function session(mode: Mode | "grant" | "cycles") {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  const server = createServer();
  try {
    context.setDefaultTimeout(10_000);
    context.on("weberror", (e) => errors.push(e.error().message));
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === "chrome-extension:" || url.origin === site.origin)
        return route.continue();
      errors.push(url.origin);
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const panel = await context.newPage();
    await panel.goto(new URL("sidepanel.html", worker.url()).href);
    const page = await context.newPage();
    await page.goto(`${site.origin}/catalog`);
    await page.bringToFront();
    await expect(panel.locator("[data-record]")).toBeVisible();
    if (mode === "grant") {
      await panel.locator("[data-record]").click();
      await panel.locator("[data-record-start]").click();
      await expect(panel.locator("[data-record-error=restart]")).toBeVisible();
      return;
    }
    const idle = await listeners(worker);
    expect(idle.network).toEqual([]);
    if (mode === "cycles") return await cycles(panel, page, worker);
    const before = await archive(worker);
    expect(before).toHaveLength(mode === "agent" ? 1 : 0);
    expect(
      await page.evaluate(() => PerformanceObserver.supportedEntryTypes.includes("longtask")),
    ).toBe(true);
    const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
    let reply: ServerResponse | undefined;
    if (mode === "agent") {
      // Hold a single local model reply until the workload ends. No API key, actions or remote server.
      // A page route does not see a fetch made by the extension worker.
      server.on("request", (request, response) => {
        request.resume();
        if (reply || request.method !== "POST" || request.url !== "/v1/chat/completions") {
          errors.push("Unexpected provider call");
          response.writeHead(404).end();
          return;
        }
        reply = response;
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing provider");
      const base = `http://127.0.0.1:${address.port}`;
      await context.route(`${base}/v1/chat/completions`, (route) => route.continue());
      await storeModels(panel, providerSettings({ endpoints: { chat: `${base}/v1` } }));
      await expect(panel.locator("[data-access=granted]")).toBeVisible();
      await panel.locator("[data-mode-menu]").click();
      await panel.locator("[data-mode=agent]").click();
    }
    if (mode !== "off") {
      await panel.locator("[data-record]").click();
      if (mode === "agent") await panel.locator("[data-record-agent]").click();
      await panel.locator("[data-reload]").uncheck();
      await panel.locator("[data-record-start]").click();
      if (mode === "agent") {
        await expect(panel.locator("[data-record-draft]")).toBeVisible();
        await panel.locator("textarea").fill("Observe local requests");
        await panel.locator("[data-send]").click();
        await expect.poll(() => !!reply).toBe(true);
        await panel.close();
        await expect.poll(badge).toBe("REC");
      } else await expect(panel.locator("[data-record-live]")).toBeVisible();
      expect((await listeners(worker)).network).toHaveLength(4);
    }
    await observe(page);
    let count = 0;
    for (const [workload, n] of Object.entries(cases)) {
      await measure(page, mode, workload, n);
      count += n;
    }
    if (mode === "manual") {
      await expect(panel.locator("[data-record-live]")).toContainText(`· ${count} ·`);
      await panel.locator("[data-record]").click();
      await expect(panel.locator("[data-record-result=stopped]")).toBeVisible();
    } else if (mode === "agent") {
      if (!reply) throw new Error("Missing local Agent request");
      reply.writeHead(200, { "Content-Type": "text/event-stream" });
      reply.end(readFileSync(join(root, "packages/llm/test/fixtures/openai-stream.sse")));
      await expect.poll(badge).toBe("");
    }
    await expect.poll(() => listeners(worker)).toEqual(idle);
    // The Agent clears its badge before the archive transaction finishes.
    if (mode === "agent")
      await expect.poll(async () => (await archive(worker)).length).toBe(before.length + 1);
    const saved = await archive(worker);
    if (mode === "off") expect(saved).toEqual(before);
    else {
      expect(saved).toHaveLength(before.length + 1);
      expect(saved).toEqual(expect.arrayContaining(before));
      const added = saved.find((r) => !before.some((old) => old.id === r.id));
      expect(added).toMatchObject({ count, reason: "stopped", origin: site.origin });
      expect(added?.rows).toHaveLength(count);
    }
    await page.evaluate(async () => (await fetch("/api/list?page=3")).json());
    expect(await archive(worker)).toEqual(saved);
  } finally {
    if (server.listening)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    await context.close();
  }
}

try {
  for (const mode of ["grant", "cycles", "off", "manual", "agent"] as const) await session(mode);
  expect(errors).toEqual([]);
  console.log("Recording checks passed");
} finally {
  await site.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
