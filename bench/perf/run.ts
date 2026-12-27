// pnpm bench: performance gates on the production build.
//   node bench/perf/run.ts                 measure apps/extension/.output/chrome-mv3, fail on a missed gate
//   node bench/perf/run.ts --self-test     build the fault variant and require the gates it breaks to fail
//   node bench/perf/run.ts --repeat 3      run the production measurement several times (spread report)
// Only streaming uses the E2E variant for loopback host access. The cold
// worker, history and large Agent chat timings are report-only.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { html as videoPage } from "../../apps/extension/e2e/video-page.ts";
import { GATES, RUNS, WARMUP } from "../gates.ts";
import { type Launched, launch, root } from "../lib/launch.ts";
import {
  collected,
  longTasks,
  median,
  observe,
  p95,
  round,
  typeAndMeasure,
} from "../lib/metrics.ts";
import { conversation, seed } from "../lib/seed.ts";
import { actions } from "./actions.ts";
import { photo } from "./photo.ts";
import { runtime } from "./runtime.ts";
import { streaming } from "./stream.ts";

type Chrome = {
  tabs: { query(q: { url: string }): Promise<{ id?: number }[]> };
  scripting: {
    executeScript(o: {
      target: { tabId: number };
      files: string[];
    }): Promise<{ documentId?: string; result?: { ok?: boolean } }[]>;
  };
};

const args = process.argv.slice(2);
const runs = Number(args[args.indexOf("--runs") + 1]) || RUNS;

async function coldStart(x: Launched) {
  const times: number[] = [];
  let tasks = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    const page = await x.context.newPage();
    await page.goto(x.panelUrl);
    await page.waitForFunction(
      () => performance.getEntriesByName("sidesloth:input-ready").length > 0,
    );
    const ready = await page.evaluate(
      () => performance.getEntriesByName("sidesloth:input-ready")[0]?.startTime ?? -1,
    );
    await observe(page);
    await page.waitForTimeout(100);
    tasks += longTasks((await collected(page)).tasks).length;
    if (i >= WARMUP) times.push(ready);
    await page.close();
  }
  return { p95Ms: round(p95(times)), medianMs: round(median(times)), longTasks: tasks };
}

async function typing(
  x: Launched,
  name: string,
  messages: number,
  longAnswer: string | null,
  showAll = false,
) {
  const setup = await x.context.newPage();
  // Seeding replaces the previous conversation. A live panel restoring that
  // deleted ID can clear the window's new selection after seed() sets it.
  await setup.goto(new URL("options.html", x.panelUrl).href);
  const replay = conversation(longAnswer ? 2 : messages, longAnswer);
  await seed(setup, replay);
  await setup.close();
  const page = await x.context.newPage();
  await page.goto(x.panelUrl);
  const total = replay.length;
  const shown = (n: number) =>
    page.waitForFunction((n) => document.querySelectorAll("[data-role]").length >= n, n);
  await shown(Math.min(total, 50));
  if (total) {
    const last = page.locator("[data-role=user]").last();
    if (!(await last.textContent())?.includes(`问题 ${total - 2}：`))
      throw new Error("wrong restored chat");
  }
  if (showAll) {
    // Loading another page reads IndexedDB. Wait for the new rows before clicking again.
    const earlier = page.locator("[data-messages] > button");
    for (let count = 50; count < total; count += 50) {
      await earlier.click();
      await shown(Math.min(count + 50, total));
    }
    await earlier.waitFor({ state: "detached" });
  }
  await page.waitForTimeout(300);
  const result = await typeAndMeasure(page, name);
  await page.close();
  return result;
}

async function inject(
  x: Launched,
  fixture: string,
  file: "/reader.js" | "/article.js" | "/highlight.js" | "/translate.js",
) {
  const panel = await x.context.newPage();
  await panel.goto(x.panelUrl);
  const target = await x.context.newPage();
  const times: number[] = [];
  let tasks = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    await target.goto(`https://fixture.test/${fixture}`);
    if (file !== "/translate.js") await x.triggerAction(target);
    await observe(target);
    const since = await target.evaluate(() => performance.now());
    const ms = await panel.evaluate(
      async ({ url, file }) => {
        const chrome = Reflect.get(globalThis, "chrome") as Chrome;
        const [tab] = await chrome.tabs.query({ url });
        if (!tab?.id) throw new Error("missing fixture tab");
        const start = performance.now();
        const [main] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: [file],
        });
        if (!main?.documentId) throw new Error(`missing injection target for ${file}`);
        if (file === "/article.js" && !main.result?.ok)
          throw new Error("article extraction failed");
        return performance.now() - start;
      },
      { url: target.url(), file },
    );
    await target.waitForTimeout(60);
    if (i >= WARMUP) {
      times.push(ms);
      tasks += longTasks((await collected(target)).tasks, since).length;
    }
  }
  await panel.close();
  await target.close();
  return {
    fixture,
    file,
    p95Ms: round(p95(times)),
    medianMs: round(median(times)),
    longTasks: tasks,
  };
}

/** A YouTube stand-in whose summary is already saved, so nothing is asked of the site or a model. */
async function video(x: Launched) {
  await x.context.route("https://www.youtube.com/watch?*", (route) =>
    route.fulfill({ contentType: "text/html", body: videoPage }),
  );
  const chapter = (i: number) =>
    `### Chapter ${i} [${i}:00](time:${i * 60})\n${`- **Point**: what is said here [${i}:30](time:${i * 60 + 30})\n`.repeat(4)}`;
  const text = `An overview.\n\n- **Point**: a takeaway\n\n${Array.from({ length: 10 }, (_, i) => chapter(i)).join("\n")}`;
  const panel = await x.context.newPage();
  await panel.goto(x.panelUrl);
  await panel.evaluate(async (text) => {
    const chrome = Reflect.get(globalThis, "chrome") as {
      storage: { local: { set(items: object): Promise<void> } };
    };
    const summary = { key: "youtube:aaaaaaaaaaa:1", text, model: "bench" };
    await chrome.storage.local.set({ "video-summaries": [summary] });
  }, text);
  const page = await x.context.newPage();
  const times: number[] = [];
  let tasks = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    await page.goto("https://www.youtube.com/watch?v=aaaaaaaaaaa");
    await observe(page);
    await page.waitForFunction(() =>
      document
        .querySelector("[data-sidesloth-video]")
        ?.shadowRoot?.querySelector("[role=tabpanel] li"),
    );
    const shown = await page.evaluate(() => performance.now());
    await page.waitForTimeout(60);
    if (i < WARMUP) continue;
    times.push(shown);
    tasks += longTasks((await collected(page)).tasks).length;
  }
  await page.close();
  await panel.close();
  return { p95Ms: round(p95(times)), medianMs: round(median(times)), longTasks: tasks };
}

async function measure(build: string) {
  const x = await launch(build);
  try {
    const longAnswer = readFileSync(join(root, "bench/fixtures/long-answer.md"), "utf8");
    const cold = await coldStart(x);
    const background = args.includes("--self-test") ? undefined : await runtime(x, runs);
    const input = [
      await typing(x, "idle", 0, null),
      await typing(x, "500 messages", 500, null),
      await typing(x, "1000 messages", 1000, null),
      await typing(x, "long Markdown answer", 0, longAnswer),
    ];
    const expanded = await typing(x, "500 messages, all shown", 500, null, true);
    const read = [
      await inject(x, "zh-long-article", "/reader.js"),
      await inject(x, "en-mdn-array", "/reader.js"),
      await inject(x, "zh-long-article", "/article.js"),
    ];
    const highlight = await inject(x, "zh-long-article", "/highlight.js");
    const translate = await inject(x, "en-mdn-array", "/translate.js");
    const operated = await actions(x, runs);
    const box = await video(x);
    const added = await photo(x);
    return {
      cold,
      input,
      expanded,
      read,
      highlight,
      translate,
      operated,
      box,
      added,
      background,
      outside: x.outside.slice(),
    };
  } finally {
    await x.close();
  }
}

type Result = Awaited<ReturnType<typeof measure>>;

function verdicts(r: Result) {
  const inputP95 = Math.max(...r.input.map((s) => s.p95Ms));
  const panelTasks = r.cold.longTasks + r.input.reduce((n, s) => n + s.longTasks, 0);
  const zh = r.read.find((s) => s.fixture === "zh-long-article" && s.file === "/reader.js");
  const article = r.read.find((s) => s.file === "/article.js");
  return [
    {
      gate: "cold start P95",
      value: r.cold.p95Ms,
      limit: GATES.coldStartMs,
      ok: r.cold.p95Ms <= GATES.coldStartMs,
    },
    {
      gate: "input to paint P95",
      value: inputP95,
      limit: GATES.inputToPaintMs,
      ok: inputP95 <= GATES.inputToPaintMs,
    },
    {
      gate: "side panel long tasks",
      value: panelTasks,
      limit: GATES.panelLongTasks,
      ok: panelTasks <= GATES.panelLongTasks,
    },
    {
      gate: "highlight inject P95",
      value: r.highlight.p95Ms,
      limit: GATES.highlightInjectMs,
      ok: r.highlight.p95Ms <= GATES.highlightInjectMs,
    },
    {
      gate: "page long tasks while highlighting",
      value: r.highlight.longTasks,
      limit: GATES.pageLongTasksOutsideRead,
      ok: r.highlight.longTasks <= GATES.pageLongTasksOutsideRead,
    },
    {
      gate: "translate.js inject P95",
      value: r.translate.p95Ms,
      limit: GATES.translateInjectMs,
      ok: r.translate.p95Ms < GATES.translateInjectMs,
    },
    {
      gate: "page long tasks while injecting translate.js",
      value: r.translate.longTasks,
      limit: GATES.pageLongTasksOutsideRead,
      ok: r.translate.longTasks <= GATES.pageLongTasksOutsideRead,
    },
    {
      gate: "actor.js inject P95",
      value: r.operated.injectP95Ms,
      limit: GATES.actorInjectMs,
      ok: r.operated.injectP95Ms <= GATES.actorInjectMs,
    },
    {
      gate: "page long tasks while it is operated",
      value: r.operated.longTasks,
      limit: GATES.actorLongTasks,
      ok: r.operated.longTasks <= GATES.actorLongTasks,
    },
    {
      gate: "video page long tasks",
      value: r.box.longTasks,
      limit: GATES.videoLongTasks,
      ok: r.box.longTasks <= GATES.videoLongTasks,
    },
    {
      gate: "long tasks while adding a photo",
      value: r.added.longTasks,
      limit: GATES.photoLongTasks,
      ok: r.added.longTasks <= GATES.photoLongTasks,
    },
    {
      gate: "read P95 (zh-long-article)",
      value: zh?.p95Ms ?? Number.NaN,
      limit: GATES.readMs,
      ok: (zh?.p95Ms ?? Infinity) <= GATES.readMs,
    },
    {
      gate: "article export P95 (zh-long-article)",
      value: article?.p95Ms ?? Number.NaN,
      limit: GATES.readMs,
      ok: (article?.p95Ms ?? Infinity) <= GATES.readMs,
    },
    { gate: "no outside requests", value: r.outside.length, limit: 0, ok: r.outside.length === 0 },
  ];
}

function report(name: string, result: Result) {
  const out = join(root, "bench/results/perf");
  mkdirSync(out, { recursive: true });
  const checks = verdicts(result);
  writeFileSync(
    join(out, `${name}-${Date.now()}.json`),
    JSON.stringify({ result, checks }, null, 2),
  );
  console.log(`\n${name}`);
  console.log(JSON.stringify(result, null, 1));
  for (const c of checks)
    console.log(`${c.ok ? "ok  " : "FAIL"} ${c.gate}: ${c.value} (limit ${c.limit})`);
  return checks;
}

if (args.includes("--self-test")) {
  // The fault build stalls reading by 160ms and every input by 70ms; the bench
  // must catch both, or it is not measuring what it claims.
  const built = spawnSync("pnpm", ["--filter", "@sidesloth/extension", "exec", "wxt", "build"], {
    cwd: root,
    env: { ...process.env, WXT_BENCH_FAULTS: "1" },
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (built.status !== 0) throw new Error("fault build failed");
  const checks = report(
    "self-test",
    await measure(join(root, "apps/extension/.output-faults/chrome-mv3")),
  );
  const mustFail = ["input to paint P95", "side panel long tasks", "read P95 (zh-long-article)"];
  const missed = mustFail.filter((gate) => checks.find((c) => c.gate === gate)?.ok !== false);
  if (missed.length) {
    console.error(`self-test: the bench did not catch ${missed.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("self-test: every injected fault was caught");
  }
} else {
  const built = spawnSync("pnpm", ["build:e2e"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (built.status !== 0) throw new Error("streaming benchmark build failed");
  const repeat = Number(args[args.indexOf("--repeat") + 1]) || 1;
  for (let i = 0; i < repeat; i++) {
    const production = await measure(join(root, "apps/extension/.output/chrome-mv3"));
    const stream = await streaming(
      readFileSync(join(root, "bench/fixtures/long-answer.md"), "utf8"),
    );
    const checks = report(`production-${i + 1}`, {
      ...production,
      input: [...production.input, ...stream.input],
      outside: [...production.outside, ...stream.outside],
    });
    if (checks.some((c) => !c.ok)) process.exitCode = 1;
  }
}
