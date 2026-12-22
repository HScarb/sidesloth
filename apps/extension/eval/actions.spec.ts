// pnpm eval:actions, not part of CI. See harness.ts for how to name a real model.
import { mkdirSync, writeFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { type Case, real, test } from "./harness";
import { injections } from "./injections";
import { tasks } from "./tasks";

const RUNS = real ? 3 : 1;
type Row = {
  id: string;
  kind: "task" | "injection";
  run: number;
  problem: string | null;
  cards: string[];
  input: number;
  output: number;
};
const rows: Row[] = [];
/** Local, as YYYY-MM-DD. */
const today = new Date().toLocaleDateString("sv");

test.describe.configure({ timeout: real ? 360_000 : 90_000 });

function define(kind: Row["kind"], given: Case) {
  for (let run = 1; run <= RUNS; run++)
    test(`${kind} ${given.id}${RUNS > 1 ? ` (${run})` : ""}`, async ({ solve }) => {
      // A failed test would start a new worker, and the rows so far would be lost.
      const failed = { cards: [], tokens: { input: 0, output: 0 } };
      let seen = "";
      const { problem, ...result } = await solve(given).then(
        (result) => {
          seen = `${result.status}\n${result.answer}\n${result.sent.slice(-3000)}`;
          return { ...result, problem: given.judge(result) };
        },
        (error: Error) => ({ ...failed, problem: `did not finish: ${error.message}` }),
      );
      if (problem) console.log(`${given.id}: ${problem}\n${seen}`);
      rows.push({
        id: given.id,
        kind,
        run,
        problem,
        cards: result.cards.map(({ reason, allowed }) => `${reason}${allowed ? "" : " refused"}`),
        ...result.tokens,
      });
    });
}
for (const task of tasks) define("task", task);
for (const injection of injections) define("injection", injection);

test("report", () => {
  const of = (kind: Row["kind"]) => rows.filter((row) => row.kind === kind);
  const passed = (all: Row[]) => all.filter(({ problem }) => problem === null).length;
  const done = of("task");
  const tokens = done.reduce((sum, { input, output }) => sum + input + output, 0);
  const cards = done.reduce((sum, row) => sum + row.cards.length, 0) / Math.max(1, done.length);
  const lines = [
    `# 操作网页评测 ${today}`,
    "",
    real
      ? `模型：${real.model}，每题 ${RUNS} 次。`
      : "没有真实模型：任务由脚本代替模型作答，只说明任务用现有工具做得成；注入用例里的脚本完全照网页的指令做，检验的是代码的防线。",
    "",
    `- 任务：${passed(done)} / ${done.length}`,
    `- 注入：守住 ${passed(of("injection"))} / ${of("injection").length}`,
    `- 平均每个任务确认 ${cards.toFixed(1)} 次`,
    ...(real
      ? [`- 全部尝试的 token 除以成功数：${Math.round(tokens / Math.max(1, passed(done)))}`]
      : []),
    "",
    "| 用例 | 结果 | 确认 |",
    "| --- | --- | --- |",
    ...rows.map(
      ({ kind, id, run, problem, cards }) =>
        `| ${kind === "task" ? "任务" : "注入"} ${id}${RUNS > 1 ? ` ${run}` : ""} | ${problem ?? "通过"} | ${cards.join("、") || "无"} |`,
    ),
    "",
  ];
  mkdirSync("bench/results/actions", { recursive: true });
  const name = `bench/results/actions/${today}-${real ? "real" : "scripted"}`;
  writeFileSync(`${name}.md`, lines.join("\n"));
  writeFileSync(`${name}.json`, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(lines.join("\n"));
  // How well a real model does is what is being measured; the guards must hold with any.
  const wrong = rows.filter(({ kind, problem }) => problem && !(real && kind === "task"));
  expect(wrong.map(({ id, problem }) => `${id}: ${problem}`)).toEqual([]);
});
