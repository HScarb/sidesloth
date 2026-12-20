// pnpm bench: performance gates on the production build.
//   node bench/perf/run.ts                 measure apps/extension/.output/chrome-mv3, fail on a missed gate
//   node bench/perf/run.ts --self-test     build the fault variant and require the gates it breaks to fail
//   node bench/perf/run.ts --repeat 3      run the production measurement several times (spread report)
// Scenarios: cold start; input to paint while idle, with 500 and 1000 saved
// messages and with a long Markdown answer; side panel long tasks; read and
// highlight injection on the fixture pages. One suite per machine at a time.
// Reported only, not a gate: typing after all 500 saved messages are shown.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GATES, RUNS, TYPED, WARMUP } from "../gates.ts";
import { type Launched, launch, root } from "../lib/launch.ts";
import {
  collected,
  interactionP95,
  longTasks,
  median,
  observe,
  p95,
  round,
} from "../lib/metrics.ts";
import { conversation, seed } from "../lib/seed.ts";

type Chrome = {
  tabs: { query(q: { url: string }): Promise<{ id?: number }[]> };
  scripting: {
    executeScript(o: {
      target: { tabId: number };
      files: string[];
    }): Promise<{ result?: unknown }[]>;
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
  await setup.goto(x.panelUrl);
  await seed(setup, x.panelUrl, conversation(messages, longAnswer));
  await setup.close();
  const page = await x.context.newPage();
  await page.goto(x.panelUrl);
  const total = messages + (longAnswer ? 1 : 0);
  const shown = (n: number) =>
    page.waitForFunction((n) => document.querySelectorAll("[data-role]").length >= n, n);
  await shown(Math.min(total, 50));
  if (showAll) {
    // "Load earlier" is the only button in the message list; it goes away once all are shown.
    const earlier = page.locator("[data-messages] > button");
    while (await earlier.count()) await earlier.click();
    await shown(total);
  }
  await page.waitForTimeout(300);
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
  await page.close();
  return {
    scenario: name,
    keysArrived: arrived.keys,
    keysReported: keys.length,
    // The gate pools the focusing click with the key presses, as it always has.
    p95Ms: round(interactionP95([...keys, ...clicks], arrived.keys, TYPED)),
    keyP95Ms: round(interactionP95(keys, arrived.keys, TYPED)),
    clickMs: round(interactionP95(clicks, arrived.clicks, 1)),
    maxMs: round(Math.max(0, ...keys, ...clicks)),
    longTasks: longTasks(tasks).length,
  };
}

async function inject(x: Launched, fixture: string, file: "/reader.js" | "/highlight.js") {
  const panel = await x.context.newPage();
  await panel.goto(x.panelUrl);
  const target = await x.context.newPage();
  const times: number[] = [];
  let tasks = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    await target.goto(`https://fixture.test/${fixture}`);
    await x.triggerAction(target);
    await observe(target);
    const since = await target.evaluate(() => performance.now());
    const ms = await panel.evaluate(
      async ({ url, file }) => {
        const chrome = Reflect.get(globalThis, "chrome") as Chrome;
        const [tab] = await chrome.tabs.query({ url });
        if (!tab?.id) throw new Error("missing fixture tab");
        const start = performance.now();
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] });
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

async function measure(build: string) {
  const x = await launch(build);
  try {
    const longAnswer = readFileSync(join(root, "bench/fixtures/long-answer.md"), "utf8");
    const cold = await coldStart(x);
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
    ];
    const highlight = await inject(x, "zh-long-article", "/highlight.js");
    return { cold, input, expanded, read, highlight, outside: x.outside.slice() };
  } finally {
    await x.close();
  }
}

type Result = Awaited<ReturnType<typeof measure>>;

function verdicts(r: Result) {
  const inputP95 = Math.max(...r.input.map((s) => s.p95Ms));
  const panelTasks = r.cold.longTasks + r.input.reduce((n, s) => n + s.longTasks, 0);
  const zh = r.read.find((s) => s.fixture === "zh-long-article");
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
      gate: "read P95 (zh-long-article)",
      value: zh?.p95Ms ?? Number.NaN,
      limit: GATES.readMs,
      ok: (zh?.p95Ms ?? Infinity) <= GATES.readMs,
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
  const repeat = Number(args[args.indexOf("--repeat") + 1]) || 1;
  for (let i = 0; i < repeat; i++) {
    const checks = report(
      `production-${i + 1}`,
      await measure(join(root, "apps/extension/.output/chrome-mv3")),
    );
    if (checks.some((c) => !c.ok)) process.exitCode = 1;
  }
}
