// Compares Defuddle and Mozilla Readability on the five fixture pages in
// Playwright's Chromium: extraction quality (points kept, noise let in),
// gzip size of a minified reader bundle, wall time of inject + parse + chunk
// over N runs, and long tasks on the page. With --extension it also times the
// production reader.js through chrome.scripting from an extension page.
// Usage: node bench/extract-compare/run.ts [--runs 30] [--extension]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { type BrowserContext, chromium, type Page } from "@playwright/test";
import { build } from "vite";
import { CASES, score } from "./cases.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const args = process.argv.slice(2);
const runs = Number(args[args.indexOf("--runs") + 1]) || 30;
const WARMUP = 3;
const GLOBAL = "__sideslothCompare";

type Sample = { wallMs: number; longTasks: number; longestMs: number };
type Outcome = {
  ok: boolean;
  doc?: { chunks: { text: string }[]; chars: number; scope: string };
};
type Chrome = {
  tabs: { query(q: { url: string }): Promise<{ id?: number }[]> };
  scripting: {
    executeScript(o: {
      target: { tabId: number };
      files: string[];
    }): Promise<{ result?: unknown }[]>;
  };
};

async function bundle(entry: string) {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: true,
      target: "chrome116",
      lib: { entry: join(here, entry), formats: ["iife"], name: GLOBAL },
    },
  });
  const [result] = Array.isArray(output) ? output : [output];
  if (!result || !("output" in result)) throw new Error("unexpected vite output");
  const chunk = result.output.find((item) => item.type === "chunk");
  if (!chunk || chunk.type !== "chunk") throw new Error("no chunk");
  return { code: chunk.code, gzip: gzipSync(chunk.code, { level: 9 }).length };
}

const fixture = (name: string) => readFileSync(join(here, "../fixtures/pages", `${name}.html`));

async function serveFixtures(context: BrowserContext, outside: string[]) {
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === "chrome-extension:") return route.continue();
    if (url.hostname === "fixture.test" && /^\/[a-z0-9-]+$/.test(url.pathname)) {
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: fixture(url.pathname.slice(1)),
      });
    }
    outside.push(url.href);
    return route.abort();
  });
  await context.addInitScript(() => {
    const tasks: { start: number; duration: number }[] = [];
    Reflect.set(window, "__longTasks", tasks);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        tasks.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: "longtask", buffered: true });
  });
}

const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
const p95 = (values: number[]) =>
  sorted(values)[Math.max(0, Math.ceil(values.length * 0.95) - 1)] ?? Number.NaN;
const median = (values: number[]) => sorted(values)[Math.floor(values.length / 2)] ?? Number.NaN;
const round = (value: number) => Math.round(value * 10) / 10;

const pageMark = (page: Page) => page.evaluate(() => performance.now());

async function longTasksSince(page: Page, since: number) {
  const tasks = await page.evaluate(
    () => Reflect.get(window, "__longTasks") as { start: number; duration: number }[],
  );
  const recent = tasks.filter((task) => task.start + task.duration >= since);
  return {
    longTasks: recent.length,
    longestMs: Math.max(0, ...recent.map((task) => task.duration)),
  };
}

function summarize(samples: Sample[]) {
  return {
    medianMs: round(median(samples.map((s) => s.wallMs))),
    p95Ms: round(p95(samples.map((s) => s.wallMs))),
    runsWithLongTask: samples.filter((s) => s.longTasks > 0).length,
    longestTaskMs: round(Math.max(...samples.map((s) => s.longestMs))),
  };
}

async function compareExtractors() {
  const extractors = {
    defuddle: await bundle("entry-defuddle.ts"),
    readability: await bundle("entry-readability.ts"),
  };
  const browser = await chromium.launch({ channel: "chromium" });
  const context = await browser.newContext();
  const outside: string[] = [];
  await serveFixtures(context, outside);
  const page = await context.newPage();
  const rows = [];
  for (const [name, { code, gzip }] of Object.entries(extractors)) {
    const script = `(async () => { ${code}; return await ${GLOBAL}.run(document); })()`;
    for (const entry of CASES) {
      const samples: Sample[] = [];
      let first: Outcome | null = null;
      for (let i = 0; i < WARMUP + runs; i++) {
        await page.goto(`https://fixture.test/${entry.fixture}`);
        const since = await pageMark(page);
        const start = performance.now();
        const result = (await page.evaluate(script)) as Outcome;
        const wallMs = performance.now() - start;
        first ??= result;
        if (i >= WARMUP) samples.push({ wallMs, ...(await longTasksSince(page, since)) });
      }
      const text = first?.doc?.chunks.map((chunk) => chunk.text).join("\n") ?? "";
      const quality = score(text, entry);
      rows.push({
        extractor: name,
        fixture: entry.fixture,
        gzip,
        chunks: first?.doc?.chunks.length ?? 0,
        chars: first?.doc?.chars ?? 0,
        scope: first?.doc?.scope ?? "empty",
        points: entry.points.length,
        missed: quality.missed,
        noise: quality.noise,
        ...summarize(samples),
      });
      console.log(JSON.stringify(rows.at(-1)));
    }
  }
  await browser.close();
  return { rows, outside };
}

async function productionReader() {
  const path = join(root, "apps/extension/.output/chrome-mv3");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [
      `--disable-extensions-except=${path}`,
      `--load-extension=${path}`,
      "--enable-unsafe-extension-debugging",
    ],
  });
  const outside: string[] = [];
  await serveFixtures(context, outside);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).hostname;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const target = await context.newPage();
  const cdp = await context.browser()?.newBrowserCDPSession();
  if (!cdp) throw new Error("missing CDP session");
  const rows = [];
  for (const entry of CASES) {
    const samples: Sample[] = [];
    for (let i = 0; i < WARMUP + runs; i++) {
      await target.goto(`https://fixture.test/${entry.fixture}`);
      const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] });
      const tab = targetInfos.find((info) => info.url === target.url());
      if (!tab) throw new Error("missing fixture target");
      await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });
      const since = await pageMark(target);
      const result = await panel.evaluate(async (url) => {
        const chrome = Reflect.get(globalThis, "chrome") as Chrome;
        const [tab] = await chrome.tabs.query({ url });
        if (!tab?.id) throw new Error("missing fixture tab");
        const start = performance.now();
        const [main] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["/reader.js"],
        });
        const ms = performance.now() - start;
        return { ms, ok: Boolean((main?.result as { ok?: boolean } | undefined)?.ok) };
      }, target.url());
      if (!result.ok) throw new Error(`reader.js failed on ${entry.fixture}`);
      if (i >= WARMUP) {
        samples.push({ wallMs: result.ms, ...(await longTasksSince(target, since)) });
      }
    }
    rows.push({ fixture: entry.fixture, ...summarize(samples) });
    console.log(JSON.stringify(rows.at(-1)));
  }
  await context.close();
  return { rows, outside };
}

const report = {
  date: new Date().toISOString(),
  runs,
  chromium: chromium.executablePath(),
  extractors: args.includes("--only-extension") ? null : await compareExtractors(),
  production: args.includes("--extension") ? await productionReader() : null,
};
const out = join(root, "bench/results/extract-compare");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `report-${Date.now()}.json`), JSON.stringify(report, null, 2));
const leaked = [...(report.extractors?.outside ?? []), ...(report.production?.outside ?? [])];
if (leaked.length) {
  console.error(`requests left the fixture host: ${leaked.join(", ")}`);
  process.exitCode = 1;
}
