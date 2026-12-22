// pnpm eval — web page QA (task type 1) in Node: happy-dom loads a saved page,
// perception reads it, core summarizes or answers, and llm talks to a model.
// Not part of CI.
//
// Real model: set SIDESLOTH_EVAL_BASE_URL, SIDESLOTH_EVAL_API_KEY and
// SIDESLOTH_EVAL_MODEL (optional SIDESLOTH_EVAL_PROTOCOL: chat, responses, anthropic or
// gemini; chat by default). OPENAI_API_KEY or
// DEEPSEEK_API_KEY alone also work with their default endpoints. --record
// saves the answers for replay. Without a key the run is a replay: recorded
// answers when present, otherwise a scripted model that cites the passages
// holding the expected points. Replays check the flow and citation handling,
// never quality. The key is read from the environment only and never written.
// Usage: node bench/eval/run.ts [--replay] [--record] (run.ts loads this file through Vite)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AnswerEvent,
  type Attachment,
  ask,
  type ChatMessage,
  summarize,
  summaryRequest,
  type Turn,
} from "@sidesloth/core";
import {
  type CallRecord,
  createLlm,
  endpointOf,
  type Llm,
  type Target,
  targetFor,
} from "@sidesloth/llm";
import { createFakeLlm, textOf } from "@sidesloth/llm/testing";
import { type PageDoc, readPage } from "@sidesloth/perception";
import { Window } from "happy-dom";
import { evaluateAgent, tabReplay } from "./agent";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

type Point = { name: string; keywords: string[]; in?: string };
type CaseTurn = {
  task: "summarize" | "ask" | "agent";
  question?: string;
  /** Selected text attached to the question, numbered from 1. */
  excerpts?: string[];
  /** From web-qa/files, attached to the question. */
  files?: string[];
  points: Point[];
  expectNoInvalidCitations?: boolean;
  /** Agent replay only: answer from what earlier turns read, without calling a tool. */
  reuse?: boolean;
};
type Case = {
  id: string;
  fixture: string | string[] | null;
  lang: string;
  description: string;
  turns: CaseTurn[];
};

const PROTOCOLS = ["chat", "responses", "anthropic", "gemini"] as const;

/** SIDESLOTH_EVAL_PROTOCOL picks the protocol (chat by default); there is a single model. */
function providerFromEnv(): Target | null {
  if (args.includes("--replay")) return null;
  const env = process.env;
  if (env.SIDESLOTH_EVAL_API_KEY && env.SIDESLOTH_EVAL_BASE_URL && env.SIDESLOTH_EVAL_MODEL) {
    const protocol = PROTOCOLS.find((p) => p === env.SIDESLOTH_EVAL_PROTOCOL) ?? "chat";
    return targetFor({
      baseURL: env.SIDESLOTH_EVAL_BASE_URL,
      apiKey: env.SIDESLOTH_EVAL_API_KEY,
      model: env.SIDESLOTH_EVAL_MODEL,
      protocol,
    });
  }
  if (env.DEEPSEEK_API_KEY) {
    return targetFor({
      baseURL: "https://api.deepseek.com/v1",
      apiKey: env.DEEPSEEK_API_KEY,
      model: "deepseek-chat",
    });
  }
  if (env.OPENAI_API_KEY) {
    return targetFor({
      baseURL: env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      apiKey: env.OPENAI_API_KEY,
      model: "gpt-4o-mini",
    });
  }
  return null;
}

/**
 * Every request goes through here; anything not bound for the provider fails the run.
 * `send` is the real fetch saved before the global one is replaced by the stub below.
 */
function guardedFetch(provider: Target, unexpected: string[], send: typeof fetch): typeof fetch {
  const allowed = new URL(endpointOf(provider)).origin;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== allowed) {
      unexpected.push(url.origin);
      return Promise.reject(new Error("unexpected destination"));
    }
    return send(input, { ...init, redirect: "error" });
  };
}

const lower = (text: string) => text.toLowerCase();
const mentions = (text: string, point: Point) =>
  point.keywords.some((k) => lower(text).includes(lower(k)));

/** Stands in for a model when there is no key: answers with the passages that hold each point. */
function scriptedModel(turnOf: () => CaseTurn): Llm {
  return createFakeLlm((req) => {
    const turn = turnOf();
    const content = req.messages.map((m) => textOf(m.content)).join("\n");
    const passages = [
      ...content.matchAll(/^\[(\d+)\][^\n]*\n([\s\S]*?)(?=^\[\d+\]|<\/page>)/gm),
    ].map((m) => ({
      label: Number(m[1]),
      text: m[2] ?? "",
    }));
    const lines = turn.points.map((point) => {
      const hit = passages.find((p) => mentions(p.text, point));
      return hit ? `- ${point.keywords[0]} [${hit.label}]` : `- ${point.name}: not found`;
    });
    const answer = turn.points.length ? lines.join("\n") : "The page does not say.";
    return { text: [answer.slice(0, 7), answer.slice(7)], usage: {} };
  });
}

type ReplayFile = Record<string, string[]>;

function recordedModel(file: string, turnKey: () => string): Llm {
  const answers = JSON.parse(readFileSync(file, "utf8")) as ReplayFile;
  const used = new Map<string, number>();
  return createFakeLlm(() => {
    const key = turnKey();
    const index = used.get(key) ?? 0;
    used.set(key, index + 1);
    const text = answers[key]?.[index] ?? "";
    return { text: [text] };
  });
}

async function load(fixture: string): Promise<PageDoc> {
  const html = readFileSync(join(here, "../fixtures/pages", `${fixture}.html`), "utf8");
  const window = new Window({ url: `https://fixture.test/${fixture}` });
  window.document.write(html);
  const result = await readPage(window.document as unknown as Document);
  await window.happyDOM.close();
  if (!result.ok) throw new Error(`${fixture} has no readable text`);
  return result.doc;
}

const KINDS: Record<string, [Attachment["kind"], string]> = {
  png: ["image", "image/png"],
  pdf: ["pdf", "application/pdf"],
  csv: ["text", "text/plain"],
};

/** The files as the extension would have stored them, and what is in them. */
function attach(names: readonly string[] = []) {
  const files = new Map<string, string>();
  const attachments = names.map((name): Attachment => {
    const [kind, mediaType] = KINDS[name.split(".").pop() ?? ""] ?? ["text", "text/plain"];
    const content = readFileSync(join(here, "web-qa/files", name));
    files.set(name, content.toString(kind === "text" ? "utf8" : "base64"));
    return { id: name, kind, name, mediaType, bytes: content.length };
  });
  return { attachments, files };
}

async function collect(events: AsyncIterable<AnswerEvent>) {
  let text = "";
  let sources: Extract<AnswerEvent, { type: "sources" }>["sources"] = [];
  for await (const event of events) {
    if (event.type === "sources") sources = event.sources;
    else if (event.type === "text") text += event.text;
    else if (event.type === "end") return { text, sources, end: event };
  }
  throw new Error("flow ended without an end event");
}

function check(turn: CaseTurn, docs: PageDoc[], result: Awaited<ReturnType<typeof collect>>) {
  const labels = [...result.text.matchAll(/\(cite:(\d+)\)/g)].map((m) => Number(m[1]));
  const cited = result.sources.filter((s) => labels.includes(s.label));
  const points = turn.points.map((point, index) => {
    const doc = docs[docs.length > 1 ? index : 0];
    return {
      name: point.name,
      inAnswer: mentions(result.text, point),
      inCitedPassage: docs.length
        ? cited.some(
            (c) =>
              doc &&
              c.snapshotId === doc.snapshotId &&
              mentions(doc.chunks.find((chunk) => chunk.id === c.chunkId)?.text ?? "", point),
          )
        : null,
    };
  });
  const citationsResolve = labels.every(
    (label) => result.sources.filter((s) => s.label === label).length === 1,
  );
  const invalidOk = !turn.expectNoInvalidCitations || result.end.invalidCitations === 0;
  const cites = docs.length
    ? turn.points.length === 0 || cited.length > 0
    : !labels.length && !result.sources.length;
  const success =
    result.end.outcome === "success" &&
    points.every((p) => p.inAnswer && p.inCitedPassage !== false) &&
    citationsResolve &&
    invalidOk &&
    cites;
  return {
    success,
    points,
    // Reported for the reviewer to judge, never a reason to fail.
    chars: result.text.replace(/\[\d+\]\(cite:\d+\)/g, "").length,
    citations: labels.length,
    citationsResolve,
    invalid: result.end.invalidCitations,
  };
}

const tokens = (calls: readonly CallRecord[]) =>
  calls.reduce(
    (sum, c) =>
      c.usage.inputTokens === null && c.usage.outputTokens === null
        ? sum
        : (sum ?? 0) + (c.usage.inputTokens ?? 0) + (c.usage.outputTokens ?? 0),
    null as number | null,
  );

/**
 * Input tokens by price. Null when any call left its cache hits out: a missing
 * figure is not a miss.
 */
function inputTokens(calls: readonly CallRecord[]) {
  let full = 0;
  let cached = 0;
  for (const { usage } of calls) {
    if (usage.inputTokens === null || usage.cachedInputTokens === null) return null;
    cached += usage.cachedInputTokens;
    full += usage.inputTokens - usage.cachedInputTokens;
  }
  return calls.length ? { full, cached } : null;
}

const provider = providerFromEnv();
const mode = provider ? "real" : "replay";
const unexpected: string[] = [];
const originalFetch = globalThis.fetch;
// Nothing in perception or core may fetch; only the model client, through its own guard.
globalThis.fetch = ((input: RequestInfo | URL) => {
  unexpected.push(String(input instanceof Request ? input.url : input));
  return Promise.reject(new Error("unexpected fetch"));
}) as typeof fetch;

const caseDir = join(here, "web-qa/cases");
const replayDir = join(here, "web-qa/replays");
const rows = [];
const recorded: Record<string, ReplayFile> = {};
for (const file of readdirSync(caseDir)
  .filter((f) => f.endsWith(".json"))
  .sort()) {
  const spec = JSON.parse(readFileSync(join(caseDir, file), "utf8")) as Case;
  const fixtures = Array.isArray(spec.fixture) ? spec.fixture : spec.fixture ? [spec.fixture] : [];
  const docs = await Promise.all(fixtures.map(load));
  let current = spec.turns[0] as CaseTurn;
  let turnKey = "";
  const replayFile = join(replayDir, `${spec.id}.json`);
  const llm: Llm = provider
    ? createLlm(provider, { fetch: guardedFetch(provider, unexpected, originalFetch) })
    : existsSync(replayFile)
      ? recordedModel(replayFile, () => turnKey)
      : scriptedModel(() => current);
  const history: Turn[] = [];
  let chat: ChatMessage[] = [];
  for (const [index, turn] of spec.turns.entries()) {
    current = turn;
    turnKey = `turn-${index + 1}`;
    const opts = {
      signal: new AbortController().signal,
      outputLang: { tag: spec.lang, followQuestion: false },
    };
    const started = performance.now();
    const question = turn.question ?? "";
    const excerpts = (turn.excerpts ?? []).map((text, i) => ({
      n: i + 1,
      text,
      tabId: 1,
      url: docs[0]?.url ?? "https://fixture.test/selected",
      title: docs[0]?.title ?? "Selected page",
      documentId: null,
    }));
    let result: Awaited<ReturnType<typeof collect>>;
    if (turn.task === "agent") {
      const queries = turn.points.map((p) => p.keywords[0] ?? "");
      const model = provider ? llm : tabReplay(queries, turn.reuse);
      const run = await evaluateAgent(docs, question, model, opts, chat);
      chat = run.messages;
      result = run;
    } else {
      result = await collect(
        turn.task === "summarize" && docs[0]
          ? summarize(docs[0], llm, opts)
          : ask({ question, excerpts, docs, history, ...attach(turn.files) }, llm, opts),
      );
    }
    const verdict = check(turn, docs, result);
    rows.push({
      case: spec.id,
      turn: index + 1,
      task: turn.task,
      outcome: result.end.outcome,
      ...verdict,
      calls: result.end.calls.length,
      models: [...new Set(result.end.calls.map((c) => c.model))],
      finish: result.end.finish,
      tokens: tokens(result.end.calls),
      input: inputTokens(result.end.calls),
      firstTokenMs: result.end.calls.at(-1)?.firstTokenMs ?? null,
      totalMs: Math.round(performance.now() - started),
      error: result.end.error?.kind ?? null,
    });
    if (args.includes("--record") && provider && turn.task !== "agent") {
      recorded[spec.id] ??= {};
      (recorded[spec.id] as ReplayFile)[turnKey] = [
        ...((recorded[spec.id] as ReplayFile)[turnKey] ?? []),
        result.text.replace(/\]\(cite:\d+\)/g, "]"),
      ];
    }
    // As the extension keeps it: a summary is a turn too, and old citations are dropped.
    if (turn.task !== "agent")
      history.push({
        question: turn.task === "summarize" ? summaryRequest(spec.lang) : question,
        excerpts,
        answer: result.text.replace(/\[\d+\]\(cite:\d+\)/g, ""),
      });
  }
}
globalThis.fetch = originalFetch;

if (args.includes("--record") && provider) {
  mkdirSync(replayDir, { recursive: true });
  for (const [id, answers] of Object.entries(recorded)) {
    writeFileSync(join(replayDir, `${id}.json`), `${JSON.stringify(answers, null, 2)}\n`);
  }
}

const successes = rows.filter((r) => r.success).length;
const allTokens = rows.reduce((n, r) => n + (r.tokens ?? 0), 0);
const summary = {
  mode,
  model: provider ? provider.model.id : "replay (no model)",
  endpoint: provider ? new URL(endpointOf(provider)).origin : null,
  turns: rows.length,
  successes,
  successRate: Math.round((successes / rows.length) * 100) / 100,
  tokensPerSuccess: provider && successes ? Math.round(allTokens / successes) : null,
  unexpectedRequests: unexpected,
};
const date = new Date().toISOString().slice(0, 10);
const reports = join(here, "reports");
mkdirSync(reports, { recursive: true });
writeFileSync(
  join(reports, `${date}-${mode}.json`),
  `${JSON.stringify({ summary, rows }, null, 2)}\n`,
);
const table = [
  "| case | turn | task | outcome | points (answer / cited passage) | chars | citations | invalid | tokens | input at full price | input from cache | first token ms | total ms | pass |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ...rows.map(
    (r) =>
      `| ${r.case} | ${r.turn} | ${r.task} | ${r.outcome} | ${r.points.map((p) => `${p.name}: ${p.inAnswer ? "yes" : "no"} / ${p.inCitedPassage === null ? "n/a" : p.inCitedPassage ? "yes" : "no"}`).join("; ") || "none"} | ${r.chars} | ${r.citations} | ${r.invalid} | ${r.tokens ?? "n/a"} | ${r.input?.full ?? "n/a"} | ${r.input?.cached ?? "n/a"} | ${r.firstTokenMs === null ? "n/a" : Math.round(r.firstTokenMs)} | ${r.totalMs} | ${r.success ? "yes" : "no"} |`,
  ),
];
writeFileSync(
  join(reports, `${date}-${mode}.md`),
  [
    `# Web page QA eval, ${date}, ${mode}`,
    "",
    mode === "replay"
      ? "Replay: answers come from recorded runs when present, otherwise from a scripted model that cites the passages holding each point. Agent cases script the provider's tab listing, searches and answer via SSE. Each expected point must be in a cited passage on its own tab. No-page QA uses a scripted answer and must have no citations. This checks reading, retrieval, prompts and citation handling end to end; it says nothing about answer quality. Answer quality is in the real-model reports next to this one."
      : `Real model ${summary.model} at ${summary.endpoint}.`,
    "",
    `Turns ${summary.turns}, passed ${summary.successes} (${summary.successRate}), tokens per success ${summary.tokensPerSuccess ?? "n/a"}, unexpected requests ${unexpected.length}.`,
    "",
    ...table,
    "",
    "Human verdict: _to be filled in by the reviewer._",
    "",
  ].join("\n"),
);
console.log(JSON.stringify(summary, null, 1));
for (const line of table) console.log(line);
if (unexpected.length || successes < rows.length) process.exitCode = 1;
