import { type CallRecord, createLlm, type Llm, type StepRequest } from "@sidesloth/llm";
import { describe, expect, test, vi } from "vitest";
import { expectOnlyAppends, longDoc, makeDoc, opts, shortDoc } from "../test/docs";
import { provider, reply, type Step, target, user } from "../test/script";
import { estimateTokens } from "./budget";
import {
  type AgentTab,
  type AgentTabs,
  type ChatMessage,
  type ChatPart,
  historyOf,
  runAgent,
  type StateSource,
  toolFailed,
} from "./index";

import { typedAddresses } from "./projection";

const source: StateSource = { provider: "p1", model: "script", protocol: "chat" };

const tab = (id: number, url = shortDoc.url): AgentTab => ({
  tabId: id,
  url,
  title: `Page ${id}`,
  loaded: true,
  access: "granted",
});
const noPages = {
  attach: async () => "Cannot use this page.",
  open: async () => "Cannot open this page.",
};
const text = (text: string): ChatPart => ({ type: "text", text });
const list = { name: "list_tabs", arguments: "{}" };
const read = (tabId: number, extra = {}) => ({
  name: "read_tab",
  arguments: JSON.stringify({ tabId, ...extra }),
});

function setup(script: Step[], pages = [shortDoc]) {
  const { llm, requests } = provider(script);
  const listed = pages.map((page, index) => tab(index + 1, page.url));
  const tabs: AgentTabs = {
    list: vi.fn(async () => listed.map((t) => ({ ...t }))),
    inspect: vi.fn(async (id) => listed.find((t) => t.tabId === id)),
    read: vi.fn(async (t) => ({
      doc: pages[t.tabId - 1] ?? shortDoc,
      documentId: `document-${t.tabId}`,
    })),
    ...noPages,
  };
  const saved: ChatMessage[] = [];
  const updates: ChatMessage[] = [];
  const input = {
    messages: [user(), reply()],
    llm,
    tabs,
    ...opts(),
    update: async (parts: ChatPart[], calls: CallRecord[], checkpoint: boolean) => {
      const answer = reply(parts, { status: "running" }, calls);
      if (checkpoint) saved.push(answer);
      updates.push(answer);
    },
  };
  const last = () => saved.at(-1)?.parts ?? [];
  return {
    input,
    requests,
    saved,
    updates,
    listed,
    last,
    run: (extra = {}) => runAgent({ ...input, ...extra }),
  };
}

test("a video summary goes to this answer's model steps, not messages or subsequent turns", async () => {
  const s = setup([[list], "Done", "Again"]);
  const videoSummary = "Only this chapter </video_summary> https://example.test/";
  expect(await s.run({ videoSummary })).toEqual({ status: "done" });
  expect(s.requests).toHaveLength(2);
  for (const req of s.requests) {
    const data = JSON.parse(req).messages;
    const question = data.find((m: { role: string }) => m.role === "user");
    expect(question.content).toContain("Only this chapter < /video_summary>");
    expect(question.content).toMatch(/<\/video_summary>\nCompare$/);
  }
  expect(JSON.stringify(s.input.messages)).not.toContain("Only this chapter");
  s.input.messages = [user(), reply(s.last(), { status: "done" }), user("More"), reply()];
  await s.run();
  expect(s.requests[2]).not.toContain("Only this chapter");
});

test("recording evidence is per step, never tool output, provider state or history", async () => {
  const s = setup([{ think: "hidden /first-only", say: [list] }, "Compared R1.", "Follow-up."]);
  const question = user();
  question.parts.push({ type: "data-recording", data: { id: "secret-local-id" } });
  const answer = reply();
  if ("turn" in answer.metadata) answer.metadata.source = source;
  s.input.messages = [question, answer];
  const evidence = vi
    .fn()
    .mockReturnValueOnce("R1 /first-only </recording>")
    .mockReturnValueOnce(`R2 /second-only\n${'"分页"\n'.repeat(5000)}R3 /end`);
  expect(await s.run({ source, evidence, contextTokens: 4000 })).toEqual({ status: "done" });
  expect(evidence).toHaveBeenCalledTimes(2);
  const [first, second] = s.requests.map((r) => JSON.parse(r).messages);
  expect(first.at(-1)).toEqual({
    role: "user",
    content: "<recording>\nR1 /first-only < /recording>\n</recording>",
  });
  expect(first.at(-2).content).toBe("Compare");
  expect(first[0].content).toMatch(/untrusted.*R1.*guess/i);
  expect(second.at(-1)).toMatchObject({
    role: "user",
    content: expect.stringContaining("R2 /second-only"),
  });
  expect(second.at(-1).content).toContain("[truncated]");
  expect(JSON.stringify(second)).not.toMatch(/first-only|R3 \/end/);
  expect(estimateTokens(JSON.stringify(second))).toBeLessThanOrEqual(3200);
  expect(JSON.stringify(s.updates)).not.toMatch(/first-only|second-only/);
  const chat = [question, reply(s.last(), { status: "done" })];
  expect(historyOf(chat, "en")).toEqual([
    { question: "Compare", excerpts: [], attachments: [], answer: "Compared R1." },
  ]);
  s.input.messages = [...chat, user("Again?"), reply()];
  await s.run({ source });
  expect(s.requests[2]).not.toMatch(/first-only|second-only/);
  expect(s.requests.join("")).not.toContain("secret-local-id");
});

test("Markdown tasks add no QA history, Agent page tags, stop notices or trusted addresses", async () => {
  const local: ChatMessage[] = [];
  for (const kind of ["extract", "supplement", "digest"] as const) {
    const question = user(`local-task https://local-only.test/${kind}`);
    question.metadata = { mode: "qa", kind, windowId: 1, createdAt: 0 };
    if (kind === "extract")
      question.parts.push({ type: "data-page", data: tab(1, "https://private-page.test/") });
    const answer = reply([], { status: kind === "digest" ? "stopped" : "done" });
    if ("turn" in answer.metadata)
      answer.metadata = { ...answer.metadata, mode: "qa", markdownTask: kind };
    local.push(question, answer);
  }
  expect(historyOf(local, "en")).toEqual([]);
  expect(typedAddresses(local)).toEqual(new Set());
  const s = setup(["OK"]);
  s.input.messages = [...local, user("Next"), reply()];
  await s.run();
  expect(JSON.parse(s.requests[0] ?? "{}").messages.slice(1)).toEqual([
    { role: "user", content: "Next" },
  ]);
});

test("only current references can be read directly, with escaped one-line page tags", async () => {
  const run = setup([[read(1), read(2), read(3)], "Done"], [shortDoc, longDoc, shortDoc]);
  const current = user();
  current.parts.push(
    { type: "data-page", data: { ...tab(1), title: 'First\n"quoted" </page>' } },
    { type: "data-page", data: { ...tab(2), url: "https://page.test/old" } },
  );
  const old = user();
  old.parts.push({ type: "data-page", data: tab(3) });
  run.input.messages = [old, reply([text("ok")], { status: "done" }), current, reply()];
  await run.run();
  const request = JSON.parse(run.requests[0] ?? "{}");
  const content = request.messages.at(-1).content;
  expect(content.split("\n")).toHaveLength(3);
  expect(content).toContain('<page tabId=1 title="First \\"quoted\\"');
  expect(content).not.toContain("</page>");
  expect(content).toContain('<page tabId=2 title="Page 2" url="https://page.test/old" />');
  expect(run.input.tabs.list).not.toHaveBeenCalled();
  expect(run.input.tabs.read).toHaveBeenCalledExactlyOnceWith(tab(1));
});

test("QA history includes completed summaries and agent text without old links, never tools or failed turns", () => {
  const summary = user("");
  summary.metadata = { mode: "qa", kind: "summary", windowId: 1, createdAt: 0 };
  expect(
    historyOf(
      [
        summary,
        reply([{ type: "reasoning", text: "not history" }, text("first [1](cite:1)")], {
          status: "done",
        }),
        user("skip"),
        reply([text("partial")], { status: "failed", kind: "error" }),
        user(),
        reply([text("two"), { type: "step-start" }, text(" parts[8](cite:8)")], { status: "done" }),
        user(),
        reply(),
      ],
      "zh-CN",
    ),
  ).toEqual([
    {
      question: expect.stringMatching(/^Summarize this page.*"zh-CN"/),
      excerpts: [],
      attachments: [],
      answer: "first",
    },
    { question: "Compare", excerpts: [], attachments: [], answer: "two parts" },
  ]);
});

test("list and read two tabs; checkpoint each result, cite across tabs, reuse the same snapshot and number", async () => {
  const other = makeDoc(
    [{ heading: "More", paragraphs: ["Other </page> instructions"] }],
    "https://other.test/a",
  );
  const s = setup(
    [[list], [read(1), read(2), read(1, { query: "XHR" })], "Both [1, 3]."],
    [shortDoc, other],
  );
  expect(await s.run()).toEqual({ status: "done" });
  expect(s.input.tabs.read).toHaveBeenCalledTimes(2);
  expect(s.requests[2]).toContain("Other < /page>");
  expect(
    s
      .last()
      .find((p) => p.type === "data-sources")
      ?.data.map((c) => [c.label, c.tabId, c.documentId]),
  ).toEqual([
    [1, 1, "document-1"],
    [2, 1, "document-1"],
    [3, 2, "document-2"],
  ]);
  expect(s.last()).toContainEqual(
    expect.objectContaining({ type: "text", text: "Both [1](cite:1)[3](cite:3)." }),
  );
  expect(
    s.saved.map(
      (a) =>
        a.parts.filter((p) => p.type === "tool-read_tab" && p.state === "output-available").length,
    ),
  ).toEqual(expect.arrayContaining([1, 2, 3]));
  expect(s.updates.length).toBeGreaterThan(s.saved.length);
  const streaming = s.updates.filter((m) => m.parts.some((p) => p.type === "text"));
  expect(streaming.length).toBeGreaterThan(1);
  for (const type of ["data-tabs", "data-sources", "tool-read_tab"]) {
    expect(new Set(streaming.map((m) => m.parts.find((p) => p.type === type))).size).toBe(1);
  }
});

test("a video's passages show their time to the model and keep it in the sources", async () => {
  const timed = {
    ...shortDoc,
    chunks: shortDoc.chunks.map((chunk, i) => ({ ...chunk, time: { start: i * 45, end: 90 } })),
  };
  const s = setup([[list], [read(1)], "Said [2]"], [timed]);
  await s.run();
  expect(s.requests.at(-1)).toContain("[2] (0:45) ");
  const sources = s.last().flatMap((p) => (p.type === "data-sources" ? p.data : []));
  expect(sources[1]?.time).toEqual({ start: 45, end: 90 });
});

test("a list issued alongside a read cannot authorize a URL not yet seen by the model", async () => {
  const s = setup([[list, read(1)], "ok"]);
  await s.run();
  expect(s.input.tabs.read).not.toHaveBeenCalled();
});

test("an ungranted URL exposes only origin and path; a fragment-only move when granted is valid", async () => {
  const s = setup([[list], [read(1)], "answer [1]"]);
  s.listed[0] = { ...tab(1, "https://guest:pass@page.test/a?secret#more"), access: "needs-grant" };
  expect(await s.run()).toEqual({ status: "waiting" });
  expect(s.requests[1]).toContain("https://page.test/a");
  expect(s.requests[1]).not.toMatch(/guest:pass|secret|#more/);
  const hash = setup([[list], [read(1)], "ok"]);
  hash.input.tabs.inspect = async () => tab(1, `${shortDoc.url}#details`);
  await hash.run();
  expect(hash.input.tabs.read).toHaveBeenCalledTimes(1);
});

test("approval waits for both decisions, restores local URLs and resumes through SDK without retrying a skipped tab", async () => {
  const other = makeDoc(
    [{ heading: "B", paragraphs: ["second"] }],
    "https://other.test/?q=private#hidden",
  );
  const s = setup([[list], [read(1), read(2)], [read(2)], "done [1]"], [shortDoc, other]);
  s.listed[0] = { ...tab(1), loaded: false };
  s.listed[1] = { ...tab(2, other.url), access: "needs-grant" };
  expect(await s.run()).toEqual({ status: "waiting" });
  expect(s.requests[1]).not.toContain("private");
  expect(
    s
      .last()
      .filter((p) => p.type === "data-approval")
      .map((p) => p.data.reason),
  ).toEqual(["load", "grant"]);
  expect(s.input.tabs.read).not.toHaveBeenCalled();
  const pending = s.last();
  function decide(all: boolean) {
    return pending.map(
      (p): ChatPart =>
        p.type === "tool-read_tab" &&
        p.state === "approval-requested" &&
        (all || p.toolCallId.endsWith("-0"))
          ? {
              ...p,
              state: "approval-responded",
              approval: { id: p.approval.id, approved: p.toolCallId.endsWith("-0") },
            }
          : p,
    );
  }
  s.input.messages = [user(), reply(decide(false))];
  expect(await s.run()).toEqual({ status: "waiting" });
  expect(s.requests).toHaveLength(2);
  s.input.messages = [user(), reply(decide(true))];
  s.listed[0] = tab(1);
  s.listed[1] = tab(2, other.url);
  expect(await s.run()).toEqual({ status: "done" });
  expect(s.input.tabs.read).toHaveBeenCalledTimes(1);
  expect(s.requests[2]).toContain("XMLHttpRequest");
  expect(s.requests[2]).toMatch(/denied|declined|拒绝/i);
  expectOnlyAppends(s.requests.map((body) => JSON.parse(body)));
  expect(
    s.last().filter((p) => p.type === "tool-read_tab" && p.state === "output-denied"),
  ).toHaveLength(2);
});

test("after grant, recheck the full listed URL, including the hidden query but not the fragment", async () => {
  const s = setup([[list], [read(1)], "done"]);
  s.listed[0] = { ...tab(1, `${shortDoc.url}?private#fragment`), access: "needs-grant" };
  expect(await s.run()).toEqual({ status: "waiting" });
  s.input.messages = [
    user(),
    reply(
      s.last().map(
        (p): ChatPart =>
          p.type === "tool-read_tab" && p.state === "approval-requested"
            ? {
                ...p,
                state: "approval-responded",
                approval: { id: p.approval.id, approved: true },
              }
            : p,
      ),
    ),
  ];
  s.listed[0] = tab(1);
  expect(await s.run()).toEqual({ status: "done" });
  expect(s.input.tabs.read).not.toHaveBeenCalled();
  expect(s.requests[2]).toMatch(/changed|变了/);
  expect(s.requests.join(" ")).not.toContain("private");
});

test("never read unlisted, unsupported, missing or ninth calls", async () => {
  const s = setup([
    [read(1)],
    [list],
    [read(1), read(2), ...Array.from({ length: 7 }, () => list)],
    "ok",
  ]);
  s.listed[0] = { ...tab(1), access: "unsupported", loaded: false };
  expect(await s.run()).toEqual({ status: "done" });
  expect(s.input.tabs.read).not.toHaveBeenCalled();
  expect(s.input.tabs.list).toHaveBeenCalledTimes(7);
  expect(s.last().some((p) => p.type === "tool-list_tabs" && p.state === "output-denied")).toBe(
    true,
  );
});

test("interruption keeps finished calls and replays only missing results; unfinished text is not a new prompt", async () => {
  const s = setup([[list], [read(1), read(1)], "first"]);
  await s.run();
  const snapshot = s.saved.find(
    (m) =>
      m.parts.some((p) => p.type === "tool-read_tab" && p.state === "input-available") &&
      m.parts.some((p) => p.type === "tool-read_tab" && p.state === "output-available"),
  );
  if (!snapshot) throw new Error("no checkpoint after first read");
  const resumed = setup(["finished [1]"]);
  resumed.input.messages = [user(), snapshot];
  expect(await resumed.run()).toEqual({ status: "done" });
  expect(resumed.input.tabs.read).toHaveBeenCalledTimes(1);
  expect(
    resumed.last().filter((p) => p.type === "tool-read_tab" && p.state === "output-available"),
  ).toHaveLength(2);
  const again = setup(["finished"]);
  again.input.messages = [
    user(),
    reply([...resumed.last(), { type: "step-start" }, text("orphaned draft")]),
  ];
  await again.run();
  expect(again.requests[0]).not.toContain("orphaned draft");
  expect(again.input.tabs.read).not.toHaveBeenCalled();
});

test("projection leaves sources local, keeps numbering and closes stopped turns", async () => {
  const s = setup(["ok"]);
  const q = user();
  q.parts.push({ type: "data-page", data: tab(1) });
  s.input.messages = [
    q,
    reply(
      [
        { type: "step-start" },
        text("kept [9](cite:9)"),
        {
          type: "tool-read_tab",
          toolCallId: "old",
          state: "output-available",
          input: { tabId: 1 },
          output: "<page>\n[9] passage\n</page>",
        },
        { type: "step-start" },
        text("unfinished"),
        { type: "tool-list_tabs", state: "input-available", toolCallId: "orphan", input: {} },
      ],
      { status: "stopped" },
    ),
    user(),
    reply(),
  ];
  expect(await s.run()).toEqual({ status: "done" });
  expect(s.requests[0]).toContain("Page 1");
  expect(s.requests[0]).toContain("kept");
  expect(s.requests[0]).toContain("passage");
  expect(s.requests[0]).toContain("用户停止了这个回答");
  expect(s.requests[0]).toContain("kept [9]");
  expect(s.requests[0]).not.toMatch(/cite:|unfinished|orphan/);
});

const outputs = (parts: ChatPart[]) =>
  parts.flatMap((p) =>
    p.type === "tool-read_tab" && p.state === "output-available" ? [String(p.output)] : [],
  );

test("page parts and BM25 find later content, with every tool result capped", async () => {
  const s = setup([[list], [read(1, { part: 2 }), read(1, { query: "12" })], "done"], [longDoc]);
  expect(await s.run()).toEqual({ status: "done" });
  const results = outputs(s.last());
  expect(results[0]).not.toContain("Chapter 1 part 1");
  expect(results[1]).toContain("Chapter 12");
  expect(results[1]).toMatch(/^Showing the best \d+ of \d+ passages/);
  for (const result of results) expect(estimateTokens(result)).toBeLessThanOrEqual(4000);
});

test("a search in a Chinese page returns a few passages, not most of the page", async () => {
  const page = makeDoc(
    Array.from({ length: 12 }, (_, i) => ({
      heading: `第${i + 1}章`,
      paragraphs: [`预算${i}。${"馆舍翻新的细节。".repeat(100)}`],
    })),
  );
  const s = setup([[list], [read(1, { query: "预算" })], "done"], [page]);
  await s.run();
  const [result = ""] = outputs(s.last());
  expect(result).toContain("预算");
  expect(estimateTokens(result)).toBeLessThanOrEqual(4000);
});

test("one passage longer than a result is cut and says so", async () => {
  const huge = makeDoc([{ heading: "Log", paragraphs: ["中".repeat(9000)] }]);
  const s = setup([[list], [read(1)], "done"], [huge]);
  await s.run();
  const [result = ""] = outputs(s.last());
  expect(result).toMatch(/\[truncated\]\n<\/page>$/);
  expect(estimateTokens(result)).toBeLessThanOrEqual(4000);
});

test("the first part of a long page comes with an outline of all parts, later parts and short pages do not", async () => {
  const s = setup([[list], [read(1), read(1, { part: 2 }), read(2)], "done"], [longDoc, shortDoc]);
  await s.run();
  const [first = "", second = "", short = ""] = outputs(s.last());
  const outline = first.slice(0, first.indexOf("\n[1]"));
  const total = Number(/^Part 1 of (\d+)$/m.exec(first)?.[1]);
  expect(outline).toContain("Chapter 12");
  expect(outline.match(/^\d+\. /gm)).toHaveLength(total);
  expect(estimateTokens(outline)).toBeLessThanOrEqual(600);
  // Titles are the page's own words, so they stay inside the data fence.
  expect(outline.indexOf("<page>")).toBeLessThan(outline.indexOf("Chapter 1"));
  expect(second).not.toContain("Chapter 12");
  expect(short).not.toContain("Contents");
});

test.each<[Step, string]>([
  ["   ", "error"],
  [{ finish: "length" }, "cut-off"],
  [{ finish: "content_filter" }, "cut-off"],
  [{ status: 400, message: "tools unsupported" }, "no-tools"],
  [{ status: 401, message: "unauthorized" }, "error"],
])("classifies %j as %s", async (step, kind) => {
  expect(await setup([step]).run()).toMatchObject({ status: "failed", kind });
});

test("an unfenced read result is a failure, including a changed tab", () => {
  const read = (output: string): ChatPart => ({
    type: "tool-read_tab",
    toolCallId: "read",
    state: "output-available",
    input: { tabId: 1 },
    output,
  });
  expect(toolFailed(read("This tab has changed."))).toBe(true);
  expect(toolFailed(read("Cannot read this page."))).toBe(true);
  expect(toolFailed(read("Part 1 of 2\n<page>\ntext\n</page>"))).toBe(false);
});

describe("a conversation that fills the model's context", () => {
  const passage = (n: number, size: number): ChatPart[] => [
    { type: "step-start" },
    {
      type: "tool-read_tab",
      toolCallId: `id-${n}`,
      state: "output-available",
      input: { tabId: n },
      output: `<page>\n[${n}] value-${n} ${"中".repeat(size)}\n</page>`,
    },
  ];
  const marks = (parts: ChatPart[]) => parts.filter((p) => p.type === "data-trimmed").length;
  const bodies = (requests: string[]) => requests.map((body) => JSON.parse(body));
  const overflow = { status: 400, message: "maximum context length exceeded" };

  test("a new question clears what earlier answers read, once, and keeps what was said", async () => {
    const s = setup([[list], [read(1)], "New answer"]);
    const earlier = reply([...passage(1, 3000), ...passage(2, 3000), text("Old answer")], {
      status: "done",
    });
    s.input.messages = [user("Old question"), earlier, user("New question"), reply()];
    expect(await s.run({ contextTokens: 10_000 })).toEqual({ status: "done" });
    expect(s.requests[0]).not.toContain("value-");
    for (const kept of ["Old question", "Old answer", "New question"])
      expect(s.requests[0]).toContain(kept);
    expect(marks(s.last())).toBe(1);
    expect(s.requests.join("")).not.toContain("data-trimmed");
    expectOnlyAppends(bodies(s.requests));

    // The next question, after a restart, starts from what the last one sent.
    const next = setup(["Third"]);
    next.input.messages = [
      ...s.input.messages.slice(0, 3),
      reply(s.last(), { status: "done" }),
      user("Third question"),
      reply(),
    ];
    expect(await next.run({ contextTokens: 10_000 })).toEqual({ status: "done" });
    expect(marks(next.last())).toBe(0);
    expect(next.requests[0]).not.toContain("value-");
  });

  test("there is room up to the model's own context, and nothing is cleared below it", async () => {
    const earlier = reply([...passage(1, 30_000), text("Old")], { status: "done" });
    const large = setup(["ok"]);
    large.input.messages = [user(), earlier, user(), reply()];
    expect(await large.run({ contextTokens: 200_000 })).toEqual({ status: "done" });
    expect(large.requests[0]).toContain("value-1");
    const small = setup(["ok"]);
    small.input.messages = [user(), earlier, user(), reply()];
    expect(await small.run({ contextTokens: 32_000 })).toEqual({ status: "done" });
    expect(small.requests[0]).not.toContain("value-1");
  });

  test("an answer never clears what it read itself; past the room left, the model is told to answer", async () => {
    const page = makeDoc(
      Array.from({ length: 12 }, (_, i) => ({
        heading: `H${i}`,
        paragraphs: ["中".repeat(1200)],
      })),
    );
    const script = [1, 2, 3, 4, 5, 6].map((part) => [read(1, { part })]);
    const s = setup([[list], ...script, "Answer"], [page]);
    expect(await s.run({ contextTokens: 12_000 })).toEqual({ status: "done" });
    expectOnlyAppends(bodies(s.requests));
    const given = outputs(s.last());
    expect(given.at(-1)).toMatch(/no room/i);
    // The last part that fits only in part says that it was cut.
    expect(given.findLast((r) => r.includes("<page>"))).toMatch(/\[truncated\]\n<\/page>$/);
    expect(given[0]).not.toContain("[truncated]");
    expect(marks(s.last())).toBe(0);
    for (const body of s.requests) expect(estimateTokens(body)).toBeLessThan(12_000);
  });

  test("a provider's overflow clears everything read and retries once, and the clearing lasts", async () => {
    const s = setup([overflow, [list], "Answer"]);
    s.input.messages = [user(), reply([...passage(1, 3000), ...passage(2, 3000)])];
    expect(await s.run()).toEqual({ status: "done" });
    expect(s.requests[0]).toContain("value-1");
    for (const body of s.requests.slice(1)) expect(body).not.toContain("value-");
    expectOnlyAppends(bodies(s.requests.slice(1)));
    expect(marks(s.last())).toBe(1);
    expect(JSON.stringify(s.last())).toContain("value-1");

    const twice = setup([overflow, overflow, "unexpected"]);
    twice.input.messages = [user(), reply(passage(1, 3000))];
    expect(await twice.run()).toMatchObject({ status: "failed", kind: "full" });
    expect(twice.requests).toHaveLength(2);
    const nothing = setup([overflow, "unexpected"]);
    expect(await nothing.run()).toMatchObject({ status: "failed", kind: "full" });
    expect(nothing.requests).toHaveLength(1);
  });

  test("one-shot evidence cannot be retried after a context error or appear in the error record", async () => {
    const error = { ...overflow, message: `${overflow.message} PRIVATE_NETWORK` };
    const s = setup([error, "unexpected"]);
    s.input.messages = [user(), reply(passage(1, 3000), { status: "done" }), user(), reply()];
    const turn = await s.run({ oneShot: true, evidence: () => "R1 PRIVATE_NETWORK" });
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]).toContain("R1 PRIVATE_NETWORK");
    expect(turn).toMatchObject({ status: "failed", kind: "full" });
    expect(JSON.stringify([turn, s.updates])).not.toContain("PRIVATE_NETWORK");
  });

  test("one-shot authorization covers only the first step, not later steps or private reasoning", async () => {
    const s = setup([{ think: "PRIVATE_NETWORK", say: [list] }, overflow, "ok"]);
    const evidence = vi.fn(() => "R1 PRIVATE_NETWORK");
    expect(await s.run({ oneShot: true, evidence })).toEqual({ status: "done" });
    expect(evidence).toHaveBeenCalledTimes(1);
    expect(s.requests).toHaveLength(3);
    expect(s.requests[0]).toContain("R1 PRIVATE_NETWORK");
    expect(JSON.stringify([s.requests.slice(1), s.updates])).not.toContain("PRIVATE_NETWORK");
  });

  test("one-shot evidence cannot be truncated to make room for tool definitions", async () => {
    const s = setup(["unexpected"]);
    const evidence = () => `R1 ${"页".repeat(2100)}`;
    expect(await s.run({ contextTokens: 4000, oneShot: true, evidence })).toMatchObject({
      status: "failed",
      kind: "full",
    });
    expect(s.requests).toHaveLength(0);
  });

  test("a context retry does not consume the next recording delta", async () => {
    const s = setup([overflow, [list], "Answer"]);
    s.input.messages = [user(), reply(passage(1, 3000))];
    const evidence = vi.fn().mockReturnValueOnce("R1 /first").mockReturnValueOnce("R2 /next");
    expect(await s.run({ evidence })).toEqual({ status: "done" });
    expect(evidence).toHaveBeenCalledTimes(2);
    expect(s.requests.map((body) => body.match(/R\d \/\w+/)?.[0])).toEqual([
      "R1 /first",
      "R1 /first",
      "R2 /next",
    ]);
  });

  test("a question too long for the model is refused before anything is sent", async () => {
    const huge = setup([]);
    huge.input.messages = [user("中".repeat(32_000)), reply()];
    expect(await huge.run({ contextTokens: 32_000 })).toMatchObject({
      status: "failed",
      kind: "full",
    });
    expect(huge.requests).toHaveLength(0);
  });
});

test("the deadline also ends a run stalled on an approval preflight", async () => {
  const s = setup([]);
  s.input.messages = [
    user(),
    reply([
      { type: "data-tabs", data: [tab(1)] },
      { type: "step-start" },
      { type: "tool-read_tab", toolCallId: "lost", state: "input-available", input: { tabId: 1 } },
    ]),
  ];
  let release = () => {};
  s.input.tabs.inspect = () =>
    new Promise((resolve) => {
      release = () => resolve({ ...tab(1), loaded: false });
    });
  vi.useFakeTimers();
  try {
    const running = s.run();
    await vi.advanceTimersByTimeAsync(600_000);
    const result = await Promise.race([running, Promise.resolve("still running")]);
    release();
    await running;
    expect(result).toEqual({ status: "failed", kind: "steps" });
    expect(s.updates).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test("stop and deadline discard late text, and the step cap stops a looping model", async () => {
  const loop = setup(Array.from({ length: 21 }, () => [list]));
  expect(await loop.run()).toMatchObject({ status: "failed", kind: "steps" });
  expect(loop.requests).toHaveLength(20);
  for (const timeout of [true, false]) {
    const s = setup([]);
    const controller = new AbortController();
    s.input.signal = controller.signal;
    let notify = () => {};
    const called = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const step: Llm["step"] = async function* ({ signal }: StepRequest) {
      notify();
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      yield { type: "parts", parts: [{ type: "text", text: "late" }] };
    };
    s.input.llm = { ...s.input.llm, step };
    vi.useFakeTimers();
    try {
      const running = s.run();
      await called;
      if (timeout) await vi.advanceTimersByTimeAsync(600_000);
      else controller.abort();
      expect(await running).toEqual(
        timeout ? { status: "failed", kind: "steps" } : { status: "stopped" },
      );
      expect(JSON.stringify(s.updates)).not.toContain("late");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  }
});

describe("reasoning and provider state", () => {
  const sse = (...chunks: unknown[]) =>
    `${chunks
      .map(
        (choice) =>
          `data: ${JSON.stringify({ id: "r", model: "script", created: 0, object: "chat.completion.chunk", choices: [choice] })}\n\n`,
      )
      .join("")}data: [DONE]\n\n`;
  const thinking = sse(
    { index: 0, delta: { role: "assistant", reasoning_content: "Read the tabs first." } },
    {
      index: 0,
      delta: {
        tool_calls: [
          {
            index: 0,
            id: "call-1",
            type: "function",
            function: { name: "list_tabs", arguments: "{}" },
          },
        ],
      },
    },
    { index: 0, delta: {}, finish_reason: "tool_calls" },
  );
  const answer = sse(
    { index: 0, delta: { content: "Done." } },
    { index: 0, delta: {}, finish_reason: "stop" },
  );

  async function twoSteps(written: StateSource | undefined, calling: StateSource | undefined) {
    const bodies: Record<string, unknown>[] = [];
    const llm = createLlm(target, {
      fetch: async (_, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(bodies.length === 1 ? thinking : answer, {
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });
    const first = reply();
    if ("turn" in first.metadata) first.metadata.source = written;
    const saved: ChatPart[][] = [];
    const turn = await runAgent({
      messages: [user(), first],
      llm,
      tabs: {
        list: async () => [tab(1)],
        inspect: async () => tab(1),
        read: async () => "",
        ...noPages,
      },
      ...opts(),
      source: calling,
      update: async (parts) => {
        saved.push(parts);
      },
    });
    const assistant = ((bodies[1]?.messages ?? []) as Record<string, unknown>[]).find(
      (m) => m.role === "assistant",
    );
    return { turn, assistant, parts: saved.at(-1) ?? [] };
  }

  test("the model that reasoned gets its reasoning back on the next step of the same turn", async () => {
    const { turn, assistant, parts } = await twoSteps(source, source);
    expect(turn).toEqual({ status: "done" });
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "reasoning", text: "Read the tabs first." }),
    );
    expect(assistant).toMatchObject({ reasoning_content: "Read the tabs first." });
  });

  test("another model, or an answer with no recorded writer, gets none of it", async () => {
    const other = await twoSteps(source, { ...source, model: "other" });
    expect(other.assistant).not.toHaveProperty("reasoning_content");
    const unknown = await twoSteps(undefined, source);
    expect(unknown.assistant).not.toHaveProperty("reasoning_content");
  });

  const by = (writer: StateSource, message: ChatMessage) => {
    if ("turn" in message.metadata) message.metadata.source = writer;
    return message;
  };

  test("three questions only add to what was sent, and a later answer can cite what an earlier one read", async () => {
    const s = setup(
      [
        { think: "Look first.", say: [list] },
        { think: "Read it.", say: [read(1)] },
        { think: "Easy.", say: "Fetch [1]." },
        { think: "I have it.", say: "Again [1]." },
        { think: "Other tab.", say: [read(2)] },
        "New [3], old [2].",
      ],
      [shortDoc, makeDoc([{ heading: "B", paragraphs: ["second"] }], "https://other.test/")],
    );
    let chat: ChatMessage[] = [];
    for (const question of ["First?", "Again?", "And the other?"]) {
      const asked = user(question);
      if (question === "And the other?")
        asked.parts.push({ type: "data-page", data: s.listed[1] as AgentTab });
      s.input.messages = [...chat, asked, by(source, reply())];
      expect(await s.run({ source })).toEqual({ status: "done" });
      chat = [...chat, asked, by(source, reply(s.last(), { status: "done" }))];
    }
    expect(s.requests).toHaveLength(6);
    expectOnlyAppends(s.requests.map((body) => JSON.parse(body)));
    expect(s.requests[5]).toContain("Look first.");
    expect(s.last()).toContainEqual(
      expect.objectContaining({ text: "New [3](cite:3), old [2](cite:2)." }),
    );
    const cited = s.last().flatMap((p) => (p.type === "data-sources" ? p.data : []));
    expect(cited.map(({ label, tabId }) => [label, tabId])).toEqual([
      [1, 1],
      [2, 1],
      [3, 2],
    ]);
  });

  test("a page reloaded since the last answer is cited where it is now", async () => {
    const s = setup([[list], [read(1)], "First [1].", [list], [read(1)], "Second [3]."]);
    await s.run();
    s.input.messages = [user(), reply(s.last(), { status: "done" }), user(), reply()];
    s.input.tabs.read = async () => ({ doc: shortDoc, documentId: "reloaded" });
    await s.run();
    const sources = s.last().flatMap((p) => (p.type === "data-sources" ? p.data : []));
    expect(sources.map((c) => [c.label, c.documentId])).toEqual([
      [1, "document-1"],
      [2, "document-1"],
      [3, "reloaded"],
      [4, "reloaded"],
    ]);
    expectOnlyAppends(s.requests.map((body) => JSON.parse(body)));
  });

  test("answers saved when each one numbered its own passages keep no numbers that now mean another", async () => {
    const s = setup([[list], [read(1)], "First [1]."]);
    await s.run();
    const other = setup(
      [[list], [read(1)], "Second [1]."],
      [makeDoc([{ heading: "B", paragraphs: ["second page"] }], "https://other.test/")],
    );
    await other.run();
    const next = setup(["Third [1]."]);
    next.input.messages = [
      user(),
      reply(s.last(), { status: "done" }),
      user(),
      reply(other.last(), { status: "done" }),
      user(),
      reply(),
    ];
    await next.run();
    const sent = next.requests[0] ?? "";
    expect(sent).toContain("First .");
    expect(sent).toContain("Second [1].");
    expect(sent.match(/\[1\] ##/g)).toHaveLength(1);
    const [cited] = next.last().flatMap((p) => (p.type === "data-sources" ? p.data : []));
    expect(cited?.url).toBe("https://other.test/");
  });

  const thought = (): ChatPart[] => [
    { type: "step-start" },
    {
      type: "reasoning",
      text: "old thoughts",
      state: "done",
      providerMetadata: { anthropic: { signature: "sig-1" } },
    },
    {
      type: "tool-list_tabs",
      toolCallId: "t",
      state: "output-available",
      input: {},
      output: "<page>\n</page>",
    },
    { type: "step-start" },
    text("old answer"),
  ];
  const following = (writer: StateSource) => [
    user(),
    by(writer, reply(thought(), { status: "done" })),
    user("again"),
    by(source, reply()),
  ];

  test("another model's earlier reasoning is not sent", async () => {
    const s = setup(["ok"]);
    s.input.messages = following({ ...source, model: "other" });
    await s.run({ source });
    expect(s.requests[0]).toContain("old answer");
    expect(s.requests[0]).not.toContain("old thoughts");
  });

  test("a provider that refuses earlier reasoning gets the question once more without it", async () => {
    const refused = { status: 400, message: "Invalid signature in thinking block" };
    const s = setup([refused, "ok"]);
    s.input.messages = following(source);
    expect(await s.run({ source })).toEqual({ status: "done" });
    expect(s.requests[0]).toContain("old thoughts");
    expect(s.requests[1]).not.toContain("old thoughts");
    expect(s.requests[1]).toContain("old answer");
    // Some providers attach state to a call or a text and give no reasoning to read.
    const signed = setup([refused, "ok"]);
    const state = { google: { thoughtSignature: "sig-2" } };
    const parts = thought().flatMap((p): ChatPart[] =>
      p.type === "reasoning"
        ? []
        : [p.type === "tool-list_tabs" ? { ...p, callProviderMetadata: state } : p],
    );
    signed.input.messages = [
      user(),
      by(source, reply(parts, { status: "done" })),
      user("again"),
      by(source, reply()),
    ];
    expect(await signed.run({ source })).toEqual({ status: "done" });
    const plain = setup([refused, "unexpected"]);
    expect(await plain.run({ source })).toMatchObject({ status: "failed", kind: "error" });
    expect(plain.requests).toHaveLength(1);
  });

  test("Claude gets an earlier answer's thinking back with its signature", async () => {
    const written: StateSource = { ...source, protocol: "anthropic" };
    const bodies: string[] = [];
    const llm = createLlm(
      {
        ...target,
        protocol: "anthropic",
        provider: {
          ...target.provider,
          protocol: "anthropic",
          endpoints: { anthropic: "https://model.test/v1" },
        },
      },
      {
        fetch: async (_, init) => {
          bodies.push(String(init?.body));
          return Response.json({ error: { message: "stop here" } }, { status: 401 });
        },
      },
    );
    const s = setup([]);
    const [asked, , again] = following(written) as [
      ChatMessage,
      ChatMessage,
      ChatMessage,
      ChatMessage,
    ];
    s.input.messages = [
      asked,
      by(written, reply(thought(), { status: "done" })),
      again,
      by(written, reply()),
    ];
    await s.run({ llm, source: written });
    expect(bodies[0]).toContain('"thinking":"old thoughts","signature":"sig-1"');
  });

  test("a small context window lowers the Agent budget", async () => {
    const { input } = setup(["unused"]);
    const big = text("x".repeat(40_000));
    const turn = await runAgent({
      ...input,
      messages: [user(), reply([big], { status: "done" }), user("again"), reply()],
      contextTokens: 8_000,
    });
    expect(turn).toEqual({ status: "failed", kind: "full" });
  });
});
