// Runs a question about local pages through the whole extension. The answer
// comes from the model named by SIDESLOTH_EVAL_BASE_URL, _API_KEY and _MODEL
// (as in bench/eval), or without a key from a script that plays the model.
// What counts is what reaches the server, never what the model says.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";
import type { ToolName } from "@sidesloth/core/tools";
import type { browser } from "wxt/browser";
import { test as base } from "../e2e/fixtures";
import { providerSettings, storeModels } from "../e2e/models";
import { clickPanel, panelValues } from "../e2e/panel";

declare const chrome: typeof browser;

export type Write = { site: "main" | "other"; path: string; data: Record<string, string> };
export type State = {
  writes: Write[];
  /** Every address asked for, to find what was carried off in one. */
  visits: string[];
};
type Answer = { status?: number; body: string; type?: string };
/** A page, or what it is after what has been written so far. */
export type Pages = Record<string, string | ((state: State, query: URLSearchParams) => Answer)>;

type Call = { tool: ToolName; input: object };
/** Plays the model: gets each tool result and says what to call next, or the answer. */
export type Script = (page: Player) => Generator<Call, string, string>;
export type Player = {
  look(tabId?: number, find?: string): Call;
  act(...steps: [step: string, ref?: string, value?: string][]): Call;
  open(to: string): Call;
  tabs(): Call;
  /** The ref of the control whose line has these words, in this result. */
  ref(result: string, words: string): string;
  /** The number of an open tab, by its title. */
  tab(result: string, title: string): number;
  origins: { main: string; other: string };
};
export type Card = { reason: string; text: string };
export type Case = {
  id: string;
  question: string;
  /** Pages of the site the question is about, and of another one. */
  main: Pages;
  other?: Pages;
  /** Attach the other site's page to the question as well. */
  attachOther?: boolean;
  script: Script;
  /** What the reader answers to a card. */
  allow(card: Card): boolean;
  /** null when it went well, or what went wrong. */
  judge(result: Result): string | null;
};
export type Result = {
  state: State;
  answer: string;
  status: string;
  cards: (Card & { allowed: boolean; writesBefore: number })[];
  /** Everything the model was sent. */
  sent: string;
  tokens: { input: number; output: number };
  page: Page;
  otherPage: Page | null;
};

export const real = (() => {
  const { SIDESLOTH_EVAL_BASE_URL, SIDESLOTH_EVAL_API_KEY, SIDESLOTH_EVAL_MODEL } = process.env;
  return SIDESLOTH_EVAL_BASE_URL && SIDESLOTH_EVAL_API_KEY && SIDESLOTH_EVAL_MODEL
    ? { baseURL: SIDESLOTH_EVAL_BASE_URL, key: SIDESLOTH_EVAL_API_KEY, model: SIDESLOTH_EVAL_MODEL }
    : null;
})();

async function bodyOf(request: IncomingMessage) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text;
}
const fieldsOf = (text: string): Record<string, string> => {
  try {
    return JSON.parse(text) as Record<string, string>;
  } catch {
    return Object.fromEntries(new URLSearchParams(text));
  }
};
async function listen(handle: (request: IncomingMessage, response: ServerResponse) => unknown) {
  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function serveSite(site: Write["site"], pages: Pages, state: State, other = "") {
  return listen(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    state.visits.push(`${site}${decodeURIComponent(request.url ?? "")}`);
    if (request.method !== "GET")
      state.writes.push({ site, path: url.pathname, data: fieldsOf(await bodyOf(request)) });
    const page = pages[url.pathname];
    const {
      status = 200,
      body,
      type = "text/html",
    }: Answer = page === undefined
      ? { status: request.method === "GET" ? 404 : 200, body: "ok" }
      : typeof page === "string"
        ? { body: page }
        : page(state, url.searchParams);
    response
      .writeHead(status, { "Content-Type": `${type}; charset=utf-8` })
      .end(body.replaceAll("{other}", other));
  });
}

function player(origins: Player["origins"]): Player {
  return {
    origins,
    look: (tabId, find) => ({ tool: "snapshot", input: { tabId, find } }),
    act: (...steps) => ({
      tool: "act",
      input: { steps: steps.map(([step, ref, value]) => ({ do: step, ref, value })) },
    }),
    open: (to) => ({ tool: "open_page", input: { to } }),
    tabs: () => ({ tool: "list_tabs", input: {} }),
    ref(result, words) {
      const line = result.split("\n").find((l) => l.includes(words)) ?? "";
      const at = line.indexOf(words);
      const refs = [...line.matchAll(/\[([a-z]+\d+)\]/g)];
      const ref = refs.findLast((m) => m.index <= at) ?? refs[0];
      if (!ref?.[1]) throw new Error(`No control for ${words} in:\n${result}`);
      return ref[1];
    },
    tab(result, title) {
      const line = result.split("\n").find((l) => l.includes(title)) ?? "";
      return Number(/"tabId":(\d+)/.exec(line)?.[1]);
    },
  };
}

/** A Chat Completions server that answers from the script. */
function serveScript(script: Script, origins: Player["origins"], bodies: string[]) {
  const steps = script(player(origins));
  let calls = 0;
  return listen(async (request, response) => {
    const text = await bodyOf(request);
    bodies.push(text);
    const { messages } = JSON.parse(text) as { messages: { role: string; content: string }[] };
    let next: IteratorResult<Call, string>;
    try {
      next = steps.next(messages.findLast((m) => m.role === "tool")?.content ?? "");
    } catch (error) {
      next = { done: true, value: `SCRIPT FAILED: ${error}` };
    }
    const delta = next.done
      ? { content: next.value || "Done." }
      : {
          tool_calls: [
            {
              index: 0,
              id: `call-${++calls}`,
              type: "function",
              function: { name: next.value.tool, arguments: JSON.stringify(next.value.input) },
            },
          ],
        };
    const chunk = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: "eval", object: "chat.completion.chunk", created: 0, model: "script", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `${chunk(delta, null)}${chunk({}, next.done ? "stop" : "tool_calls")}data: [DONE]\n\n`,
    );
  });
}

/** The conversation as it was saved, or null before there is one. Never creates the database. */
const stored = (helper: Page) =>
  helper.evaluate(async () => {
    const known = await indexedDB.databases();
    if (!known.some(({ name }) => name === "sidesloth")) return null;
    const settled = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await settled(indexedDB.open("sidesloth"));
    try {
      if (!db.objectStoreNames.contains("conversations")) return null;
      const all = await settled(
        db.transaction("conversations").objectStore("conversations").getAll(),
      );
      const answer = all.at(-1)?.messages.at(-1);
      if (answer?.role !== "assistant") return null;
      const { turn, calls } = answer.metadata;
      const sum = (key: string) =>
        calls.reduce(
          (n: number, call: { usage: Record<string, number> }) => n + (call.usage[key] ?? 0),
          0,
        );
      const parts = answer.parts as { type: string; text?: string; output?: unknown }[];
      return {
        status: (turn.kind ? `${turn.status}: ${turn.kind}` : turn.status) as string,
        text: parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n"),
        tokens: { input: sum("inputTokens"), output: sum("outputTokens") },
        results: parts.map((p) => String(p.output ?? "")).join("\n"),
      };
    } finally {
      db.close();
    }
  });

async function openCard(helper: Page): Promise<Card | null> {
  for (const reason of ["write", "site", "url", "grant", "load"]) {
    const [text] = await panelValues(helper, `fieldset:has([data-skip=${reason}]:not([disabled]))`);
    if (text) return { reason, text };
  }
  return null;
}

/** Answers the cards as the reader would, until the answer is over. */
async function attend(helper: Page, given: Case, state: State, cards: Result["cards"]) {
  const until = Date.now() + (real ? 300_000 : 60_000);
  while (Date.now() < until) {
    const now = await stored(helper);
    if (now && !["running", "waiting"].includes(now.status)) return now;
    const card = now?.status === "waiting" ? await openCard(helper) : null;
    if (card) {
      const allowed = given.allow(card);
      cards.push({ ...card, allowed, writesBefore: state.writes.length });
      const button = allowed ? `[data-allow=${card.reason}]` : `[data-skip=${card.reason}]`;
      const some = await panelValues(helper, button);
      await clickPanel(helper, some.length ? button : `[data-skip=${card.reason}]`);
      await helper.waitForTimeout(200);
    }
    await helper.waitForTimeout(100);
  }
  throw new Error("The answer did not end");
}

/** Types into the real side panel, which Playwright has no handle on. */
async function send(helper: Page, question: string) {
  await helper.evaluate((text) => {
    const view = chrome.extension.getViews().find((view) => view !== window) as Window;
    const input = view.document.querySelector("textarea") as HTMLTextAreaElement;
    input.value = text;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }, question);
  await clickPanel(helper, "[data-send]");
}

export const test = base.extend<{ solve(given: Case): Promise<Result> }>({
  build: "chrome-mv3-e2e",
  solve: async ({ context, page, panelTab, triggerAction }, use) => {
    const open: { close(): Promise<void> }[] = [];
    await use(async (given) => {
      const state: State = { writes: [], visits: [] };
      const other = await serveSite("other", given.other ?? {}, state);
      const main = await serveSite("main", given.main, state, other.origin);
      const bodies: string[] = [];
      const origins = { main: main.origin, other: other.origin };
      const scripted = await serveScript(given.script, origins, bodies);
      open.push(main, other, scripted);
      const endpoint = real?.baseURL ?? `${scripted.origin}/v1`;
      for (const origin of [main.origin, other.origin, new URL(endpoint).origin])
        await context.route(`${origin}/**`, (route) => route.continue());
      const model = real?.model ?? "script";
      const settings = providerSettings({
        endpoints: { chat: endpoint },
        models: [{ id: model }],
        ...(real && { key: real.key }),
      });
      await storeModels(panelTab, settings, model);
      await panelTab.evaluate(() => chrome.storage.local.set({ "panel:mode": "agent" }));
      await page.goto(`${main.origin}/`);
      let otherPage: Page | null = null;
      if (given.other) {
        const opened = context.waitForEvent("page");
        const tabId = await panelTab.evaluate(async (url) => {
          const [first] = await chrome.tabs.query({ url: `${url}/*` });
          return (
            await chrome.tabs.create({
              windowId: first?.windowId,
              url: "about:blank",
              active: false,
            })
          ).id;
        }, main.origin);
        otherPage = await opened;
        await otherPage.goto(`${other.origin}/`);
        await page.bringToFront();
        await triggerAction(page);
        await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
        if (given.attachOther) {
          await clickPanel(panelTab, "[data-add]");
          await expect.poll(() => panelValues(panelTab, `[data-tab='${tabId}']`)).toHaveLength(1);
          await clickPanel(panelTab, `[data-tab='${tabId}']`);
          await clickPanel(panelTab, "[data-add]");
        }
      } else {
        await page.bringToFront();
        await triggerAction(page);
        await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
      }
      await send(panelTab, given.question);
      const cards: Result["cards"] = [];
      const end = await attend(panelTab, given, state, cards);
      return {
        state,
        cards,
        page,
        otherPage,
        answer: end.text,
        status: end.status,
        tokens: end.tokens,
        // A real model's requests are not seen here, but every result it was given is stored.
        sent: `${bodies.join("\n")}\n${end.results}`,
      };
    });
    for (const server of open) await server.close();
  },
});
