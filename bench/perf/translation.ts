// node bench/perf/translation.ts after pnpm build:e2e. Injection alone is gated in run.ts.
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, type Worker } from "@playwright/test";
import { providerSettings, storeModels } from "../../apps/extension/e2e/models.ts";
import { GATES } from "../gates.ts";
import { launch, root } from "../lib/launch.ts";
import { collected, longTasks, observe, p95, round } from "../lib/metrics.ts";

const PAGE = "https://translation.test/field-notes";
const HOST = "span[data-sidesloth-translation]";
const CYCLES = 20;
// Keep 32 full batches in view even after the translations have been inserted.
const COUNT = 32 * 6;
const html = `<!doctype html><html lang="en"><style>
  body { display:grid; grid-template-columns:repeat(3,1fr); font:14px/20px sans-serif }
  p { margin:0; height:96px }
</style><body>${Array.from(
  { length: COUNT },
  (_, i) =>
    `<p>At station ${i + 1}, the team used <code>read()</code> to measure the water level before dawn.</p>`,
).join("")}</body></html>`;

// Keep the entire directory in view too. The first ten cards have seven tags,
// the remaining 37 have six, so 292 positions share only seven source texts.
const tags = ["Math", "Coding", "Reasoning", "Writing", "Vision", "Audio", "Tools"];
const directory = `<!doctype html><html lang="en"><style>
  body { font:14px/20px sans-serif }
  nav, menu, .tags { display:flex; flex-wrap:wrap; gap:8px; padding:0 }
  main { display:grid; grid-template-columns:repeat(3,1fr); gap:16px }
  main a { display:flex; flex-direction:column; gap:4px }
  h3, p { margin:0 }
  p { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden }
</style><body>
  <nav>
    ${["Models", "Evaluations", "Data", "Charts", "News", "Pricing", "About", "Reports", "Help"]
      .map((label) => `<a href="#${label}">${label}</a>`)
      .join("")}
    <a href="#build" style="display:flex"><svg width="16" height="16"><circle cx="8" cy="8" r="5"/></svg>Build Custom Evals</a>
  </nav>
  <menu>${Array.from({ length: 24 }, (_, i) => `<button>Filter ${i + 1}</button>`).join("")}</menu>
  <main>${Array.from(
    { length: 47 },
    (_, i) => `<a href="#evaluation-${i + 1}">
      <h3>Evaluation ${i + 1}</h3>
      <p>In test ${i + 1}, each model compares several proposed solutions to a practical problem and explains which approach meets the requirements with the fewest assumptions.</p>
      <div class="tags">${tags
        .slice(0, i < 10 ? 7 : 6)
        .map((tag) => `<span>${tag}</span>`)
        .join("")}</div>
    </a>`,
  ).join("")}</main>
</body></html>`;

type Resources = { observers: number; ports: number; peakPorts: number };
declare const chrome: {
  tabs: { query(q: { url: string }): Promise<{ id?: number }[]> };
  contextMenus: { onClicked: { dispatch(info: object, tab: object): void } };
  storage: { local: { set(data: object): Promise<void> } };
  scripting: { executeScript(options: object): Promise<{ result?: Resources }[]> };
  runtime: {
    connect(...args: unknown[]): {
      disconnect(): void;
      onDisconnect: { addListener(fn: () => void): void };
    };
  };
};

// Instrument only the extension's isolated world in this temporary document. A port can
// close locally (disconnect) or remotely (onDisconnect); the same port counts only once.
function resources(worker: Worker, tabId: number) {
  return worker.evaluate(async (tabId) => {
    const [main] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const scope = globalThis as { translationProbe?: () => Resources };
        if (scope.translationProbe) return scope.translationProbe();
        const observers = new Set<object>();
        const ports = new Set<object>();
        let peakPorts = 0;
        for (const { prototype } of [MutationObserver, IntersectionObserver, ResizeObserver]) {
          for (const method of ["observe", "disconnect"] as const) {
            const original = prototype[method];
            Reflect.set(prototype, method, function (this: object, ...args: unknown[]) {
              if (method === "observe") observers.add(this);
              else observers.delete(this);
              return Reflect.apply(original, this, args);
            });
          }
        }
        const connect = chrome.runtime.connect.bind(chrome.runtime);
        chrome.runtime.connect = (...args) => {
          const port = connect(...args);
          ports.add(port);
          peakPorts = Math.max(peakPorts, ports.size);
          const disconnect = port.disconnect.bind(port);
          port.onDisconnect.addListener(() => ports.delete(port));
          port.disconnect = () => {
            ports.delete(port);
            disconnect();
          };
          return port;
        };
        scope.translationProbe = () => ({
          observers: observers.size,
          ports: ports.size,
          peakPorts,
        });
        return scope.translationProbe();
      },
    });
    if (!main?.result) throw new Error("Missing translation resource probe");
    return main.result;
  }, tabId);
}

function provider(isDirectory: boolean) {
  const sources = new Set<string>();
  const stats = { requests: 0, activeRequests: 0, peakRequests: 0, paragraphs: 0 };
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    stats.requests++;
    stats.peakRequests = Math.max(stats.peakRequests, ++stats.activeRequests);
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    res.once("close", () => stats.activeRequests--);
    req.on("end", () => {
      let content: string;
      try {
        const prompt: string = JSON.parse(body).messages.at(-1).content;
        const rows: { id: number; text: string }[] = JSON.parse(
          prompt.replace(/^<page>\s*|\s*<\/page>$/g, ""),
        );
        for (const { text } of rows) sources.add(text);
        content = JSON.stringify(
          rows.map(({ id, text }) => ({
            id,
            text: isDirectory
              ? text.startsWith("In test ")
                ? "模型需要比较多个方案，并解释哪个方案以最少的假设满足要求。"
                : "译文"
              : text.replace(
                  /At station (\d+), the team used (.+) to measure the water level before dawn\./,
                  "黎明前，团队在第$1站用$2测量了水位。",
                ),
          })),
        );
        stats.paragraphs += rows.length;
      } catch {
        res.writeHead(400).end("Expected a <page> translation batch");
        return;
      }
      const choices = [{ index: 0, delta: { content }, finish_reason: "stop" }];
      // Leave enough time for requests to overlap. Chromium may cap HTTP/1.1 below 32.
      const timer = setTimeout(() => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
      }, 60);
      res.once("close", () => clearTimeout(timer));
    });
  });
  return { server, stats, sources };
}

async function measure(concurrency: number, scenario: "field-notes" | "directory") {
  const isDirectory = scenario === "directory";
  const positions = isDirectory ? 9 + 1 + 24 + 47 * 2 + 292 : COUNT;
  const { server, stats, sources } = provider(isDirectory);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing provider address");
    const chat = `http://127.0.0.1:${address.port}/v1`;
    const x = await launch(
      join(root, "apps/extension/.output/chrome-mv3-e2e"),
      `${chat}/chat/completions`,
    );
    try {
      const worker = x.context.serviceWorkers()[0];
      if (!worker) throw new Error("Missing extension worker");
      const setup = await x.context.newPage();
      await setup.goto(new URL("options.html", x.panelUrl).href);
      await storeModels(setup, providerSettings({ endpoints: { chat } }));
      await setup.close();
      await worker.evaluate(
        (concurrency) =>
          chrome.storage.local.set({
            "translation-settings": { model: "follow", language: "zh-CN", concurrency },
          }),
        concurrency,
      );
      const page = await x.context.newPage();
      await page.setViewportSize({ width: 1280, height: 6400 });
      await page.route(PAGE, (route) =>
        route.fulfill({ contentType: "text/html", body: isDirectory ? directory : html }),
      );
      await page.goto(PAGE);
      await page.bringToFront();
      const [tab] = await worker.evaluate((url) => chrome.tabs.query({ url }), PAGE);
      if (!tab?.id) throw new Error("Missing translation tab");
      const tabId = tab.id;
      const probe = () => resources(worker, tabId);
      const original = await page.evaluate(() => document.documentElement.outerHTML);
      const labels = isDirectory
        ? await page.locator("nav a, menu button, h3, p, .tags > span").allTextContents()
        : [];
      const toggle = async (count: number) => {
        const start = performance.now();
        await worker.evaluate(
          ({ tab, pageUrl }) => {
            chrome.contextMenus.onClicked.dispatch(
              { menuItemId: "translate-page", frameId: 0, editable: false, pageUrl },
              tab,
            );
          },
          { tab, pageUrl: PAGE },
        );
        try {
          await page.waitForFunction(
            ({ host, count }) => document.querySelectorAll(host).length === count,
            { host: HOST, count },
            { timeout: 10_000 },
          );
        } catch (cause) {
          const shown = await page.locator(HOST).count();
          throw new Error(
            `${scenario}: expected ${count} hosts, saw ${shown} after ${stats.requests} requests`,
            { cause },
          );
        }
        return round(performance.now() - start);
      };
      expect(await probe()).toEqual({ observers: 0, ports: 0, peakPorts: 0 });
      expect(stats.requests).toBe(0);
      await observe(page);
      const since = await page.evaluate(() => performance.now());
      const opens: number[] = [];
      const closes: number[] = [];
      let firstRequests = 0;
      for (let i = 0; i < CYCLES; i++) {
        opens.push(await toggle(positions));
        if (i === 0) {
          firstRequests = stats.requests;
          expect(stats.paragraphs).toBe(sources.size);
          if (isDirectory) {
            expect(labels).toHaveLength(positions);
            expect(sources).toEqual(new Set(labels));
          } else expect(stats.paragraphs).toBe(COUNT);
          expect((await probe()).observers).toBeGreaterThan(0);
        }
        if (isDirectory) {
          // Count translated originals, not just hosts. A clamped description needs a sibling.
          const covered = await page.evaluate(
            (host) =>
              document.querySelectorAll(
                `nav a:has(${host}), menu button:has(${host}), h3:has(${host}),
                 p:has(+ ${host} + .tags), .tags > span:has(${host})`,
              ).length,
            HOST,
          );
          expect(covered).toBe(positions);
        }
        closes.push(await toggle(0));
        expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(original);
        expect(await probe()).toMatchObject({ observers: 0, ports: 0 });
        expect(stats.requests).toBe(firstRequests);
      }
      await page.waitForTimeout(100);
      const tasks = longTasks((await collected(page)).tasks, since);
      const idle = await probe();
      const hosts = await page.locator(HOST).count();
      console.log(
        JSON.stringify({
          scenario,
          concurrency,
          cycles: CYCLES,
          positions,
          uniqueSources: sources.size,
          firstMs: opens[0],
          cachedP95Ms: p95(opens.slice(1)),
          restoreP95Ms: p95(closes),
          ...stats,
          refetches: stats.requests - firstRequests,
          ...idle,
          hosts,
          longTasks: tasks.length,
        }),
      );
      expect(hosts).toBe(0);
      expect(idle).toMatchObject({ observers: 0, ports: 0 });
      expect(idle.peakPorts).toBeGreaterThan(0);
      expect(stats.peakRequests).toBeGreaterThanOrEqual(concurrency === 2 ? 2 : 3);
      expect(stats.peakRequests).toBeLessThanOrEqual(concurrency);
      expect(stats.activeRequests).toBe(0);
      expect(stats.requests).toBe(firstRequests);
      expect(tasks).toHaveLength(GATES.pageLongTasksOutsideRead);
      expect(x.outside).toEqual([]);
    } finally {
      await x.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

for (const concurrency of [2, 32]) {
  await measure(concurrency, "field-notes");
  await measure(concurrency, "directory");
}
