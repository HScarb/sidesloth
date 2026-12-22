// actor.js on a page of 13,000 elements: how long it takes to put it there,
// and whether seeing and operating the page ever holds up the page itself.
import { WARMUP } from "../gates.ts";
import type { Launched } from "../lib/launch.ts";
import { collected, longTasks, median, observe, p95, round } from "../lib/metrics.ts";

const URL = "https://big.test/orders";
const ROWS = 1000;
const cells = (i: number) =>
  `<tr><td>SO-${i}</td><td><span>客户${i}</span></td><td>¥${i}.00</td><td><span>待付款</span></td><td><input value="备注${i}"></td><td><button>编辑</button><button>删除</button></td></tr>`;
const PAGE = `<!doctype html><title>订单</title><h1>订单</h1><label>搜索<input id="q"></label>
<table>${Array.from({ length: ROWS }, (_, i) => cells(i)).join("")}</table>`;

type Chrome = {
  tabs: { query(q: { url: string }): Promise<{ id?: number }[]> };
  scripting: { executeScript(o: object): Promise<{ result?: unknown }[]> };
};

export async function actions(x: Launched, runs: number) {
  await x.context.route(URL, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: PAGE }),
  );
  const panel = await x.context.newPage();
  await panel.goto(x.panelUrl);
  const target = await x.context.newPage();
  const injected: number[] = [];
  const views: number[] = [];
  let tasks = 0;
  let elements = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    await target.goto(URL);
    await target.waitForTimeout(100);
    elements = await target.evaluate(() => document.getElementsByTagName("*").length);
    await observe(target);
    const since = await target.evaluate(() => performance.now());
    const measured = await panel.evaluate(async (url) => {
      const { tabs, scripting } = Reflect.get(globalThis, "chrome") as Chrome;
      const [tab] = await tabs.query({ url });
      if (!tab?.id) throw new Error("missing fixture tab");
      const page = { tabId: tab.id };
      const start = performance.now();
      await scripting.executeScript({ target: page, files: ["/actor.js"] });
      const injected = performance.now() - start;
      const tell = async (command: object) => {
        const [main] = await scripting.executeScript({
          target: page,
          args: [command],
          func: (command: object) =>
            Reflect.get(globalThis, Symbol.for("sidesloth.actor"))(command),
        });
        return main?.result as { ok?: boolean; lines?: [string, number][] };
      };
      const looked = performance.now();
      const { lines = [] } = await tell({ type: "view", letter: "a" });
      const view = performance.now() - looked;
      const ref = Number(/\[a(\d+)\] textbox "搜索"/.exec(lines.map(([l]) => l).join("\n"))?.[1]);
      const step = { do: "fill", ref, value: "SO-9" };
      const prepared = await tell({ type: "prepare", step, letter: "a" });
      const done = await tell({ type: "perform", step, guard: true });
      if (!prepared.ok || !done.ok) throw new Error("the page could not be operated");
      await tell({ type: "view", letter: "a", reach: 3 });
      await tell({ type: "view", letter: "a", find: "SO-999" });
      await tell({ type: "end" });
      return { injected, view };
    }, URL);
    await target.waitForTimeout(60);
    if (i < WARMUP) continue;
    injected.push(measured.injected);
    views.push(measured.view);
    tasks += longTasks((await collected(target)).tasks, since).length;
  }
  await panel.close();
  await target.close();
  return {
    elements,
    injectP95Ms: round(p95(injected)),
    viewP95Ms: round(p95(views)),
    viewMedianMs: round(median(views)),
    longTasks: tasks,
  };
}
