import type { ChatMessage, Mode, TurnState } from "@sidesloth/core";
import { render } from "@solidjs/web";
import { createSignal, createStore, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { type Chat, createChat } from "../chat/chat";
import type { ChatState, CitationOutcome } from "../chat/types";
import { openOptions } from "../platform/open-options";
import type { ModelsRead } from "../platform/settings";
import { modelsRead, PROVIDER_ID, testModel, testProvider } from "../testing/models";
import { other, page, panel as renderPanel } from "../testing/panel";

vi.mock("../chat/chat", () => ({ createChat: vi.fn() }));
vi.mock("../platform/open-options", () => ({ openOptions: vi.fn(async () => undefined) }));
vi.mock("../platform/chat-store", () => ({ createChatStore: () => ({}) }));
vi.mock("../platform/page-access", () => ({ createChromePageAccess: () => ({}) }));

function answer(
  turn: TurnState,
  mode: Mode = "agent",
  parts: ChatMessage["parts"] = [],
): ChatMessage {
  return {
    id: "reply",
    role: "assistant",
    parts,
    metadata: {
      mode,
      turn,
      model: "test-model",
      calls: [],
      runId: "run",
      createdAt: 1,
      updatedAt: 1,
    },
  };
}

let dispose: () => void;
const panel = (...args: Parameters<typeof renderPanel>) => {
  const rendered = renderPanel(...args);
  dispose = rendered.dispose;
  return rendered;
};
beforeEach(() => {
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en-US");
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key, args) =>
    [key, args].join(" ").trim(),
  );
});
afterEach(() => {
  dispose();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

test("mentions ignore email and composition, then select one tab without losing the suffix", async () => {
  const { chat, input, type, el } = panel();
  type("a@b");
  input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  type("Compare ＠SQL");
  expect(chat.listRefs).not.toHaveBeenCalled();
  input.dispatchEvent(new Event("compositionend", { bubbles: true }));
  await vi.waitFor(() => expect(el.querySelector('[role="menuitemcheckbox"]')).not.toBeNull());
  input.value = "Compare ＠SQL with this";
  input.setSelectionRange(12, 12);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await vi.waitFor(() => expect(input.value).toBe("Compare  with this"));
  expect(chat.listRefs).toHaveBeenCalledOnce();
  expect(chat.toggleRef).toHaveBeenCalledOnce();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(el.querySelector('[role="menu"]')).toBeNull();
});

test("Backspace removes the last reference only in an empty draft and hides both summaries", () => {
  const { chat, input, type, el } = panel({ refs: [other] });
  expect(el.querySelector("[data-summarize],[data-suggestion=summary]")).toBeNull();
  const back = () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  type("text");
  back();
  expect(chat.removeRef).not.toHaveBeenCalled();
  type("");
  back();
  expect(chat.removeRef).toHaveBeenCalledWith(4);
});

const excerpt = { ...page, n: 1, text: "Selected words", documentId: "doc" };

test("a selection is offered until it is added, and again once it is removed", () => {
  const { chat, click, el, set, input } = panel();
  const offered = () => el.querySelector("[data-add-excerpt]")?.textContent;
  const change = (fields: Partial<ChatState>) => {
    set((s) => {
      Object.assign(s, fields);
    });
    flush();
  };
  expect(offered()).toBeUndefined();
  change({ selection: { text: excerpt.text, documentId: "doc" } });
  expect(offered()).toContain("Selected words");
  click("[data-add-excerpt]");
  expect(chat.addSelection).toHaveBeenCalledOnce();
  input.blur();
  change({ excerpts: [excerpt] });
  expect(offered()).toBeUndefined();
  expect(document.activeElement).toBe(input);
  expect(input.placeholder).toBe("excerpt_question");
  expect(el.querySelector("[data-summarize],[data-suggestion=summary]")).toBeNull();
  change({ target: { ...page, tabId: 4 } });
  expect(el.querySelector("[data-excerpt]")?.textContent).toContain(page.title);
  expect(offered()).toContain("Selected words");
  change({ target: page, excerpts: [] });
  expect(offered()).toContain("Selected words");
});

test("Backspace removes excerpts before pages; an arriving excerpt closes the history", () => {
  const { chat, click, el, set, input } = panel({ refs: [other], excerpts: [excerpt] });
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  expect(chat.removeExcerpt).toHaveBeenCalledExactlyOnceWith(1);
  expect(chat.removeRef).not.toHaveBeenCalled();
  click("[data-history]");
  expect(el.querySelector("[inert]")).not.toBeNull();
  set((s) => {
    s.excerpts = [excerpt, { ...excerpt, n: 2, text: "More" }];
  });
  flush();
  expect(el.querySelector("[inert]")).toBeNull();
});

test("a sent excerpt goes back to the page, or shows its text when it is gone", async () => {
  const sent: ChatMessage = {
    id: "asked",
    role: "user",
    metadata: { mode: "qa", windowId: 1, createdAt: 1 },
    parts: [
      { type: "text", text: "Why?" },
      { type: "data-excerpt", data: excerpt },
    ],
  };
  const { chat, click, el } = panel({ messages: [sent] });
  chat.openExcerpt.mockResolvedValue({ fallback: "content-changed", excerpt: excerpt.text });
  click("[data-sent-excerpt]");
  expect(chat.openExcerpt).toHaveBeenCalledWith(excerpt);
  await vi.waitFor(() =>
    expect(el.querySelector("[data-fallback]")?.textContent).toContain(excerpt.text),
  );
});

test("plus supports arrow selection, keeps the menu open, caps the rendered rows and returns focus", async () => {
  const { chat, click, input, el, set } = panel();
  const tabs = Array.from({ length: 60 }, (_, index) => ({ ...other, tabId: index + 10 }));
  chat.listRefs.mockResolvedValueOnce(tabs);
  click("[data-add]");
  await vi.waitFor(() => expect(el.querySelector("[data-tab]")).not.toBeNull());
  expect(el.querySelectorAll("[data-tab]").length).toBeLessThan(20);
  const search = el.querySelector("[data-picker] input");
  expect(document.activeElement).toBe(search);
  const press = (key: string) => {
    search?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    flush();
  };
  press("ArrowDown");
  press("Enter");
  expect(chat.toggleRef).toHaveBeenCalledWith(tabs[1]);
  set((draft) => {
    draft.refs = tabs.slice(0, 4);
  });
  flush();
  expect(el.querySelector("[data-tab='14']:disabled")).not.toBeNull();
  expect(el.querySelector("[data-tab='11']")?.getAttribute("aria-checked")).toBe("true");
  expect(el.textContent).toContain("tabs_full");
  press("Escape");
  expect(el.querySelector("[data-picker]")).toBeNull();
  expect(document.activeElement).toBe(el.querySelector("[data-add]"));
});

test("an unmatched mention still sends on Enter", async () => {
  const { chat, input, type, el } = panel();
  type("@unmatched");
  await vi.waitFor(() => expect(el.textContent).toContain("tabs_empty"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(chat.ask).toHaveBeenCalledWith("@unmatched", "qa");
});

test("empty chat offers three local suggestions and a detachable current page, with no title bar", () => {
  const { el, click, chat, set } = panel();
  expect(el.querySelector("h1")).toBeNull();
  expect(el.querySelectorAll("[data-suggestion]")).toHaveLength(3);
  expect(chat.read).not.toHaveBeenCalled();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(el.querySelector("[data-doc]")).toBeNull();
  click("[data-page]");
  expect(el.textContent).toContain(page.url);
  click("[data-doc=idle] button");
  expect(chat.read).toHaveBeenCalledOnce();
  set((s) => {
    s.access = "needs-grant";
  });
  flush();
  click("[data-grant]");
  expect(chat.grant).toHaveBeenCalledOnce();
  click("[data-detach]");
  expect(chat.setIncludePage).toHaveBeenCalledWith(false);
  expect(el.querySelector("[data-summarize]")).toBeNull();
  // It comes back from the + menu, where it is the first row.
  expect(el.querySelector("[data-page]")).toBeNull();
});

const suggestions = (el: Element) =>
  [...el.querySelectorAll("[data-suggestion]")].map((button) =>
    button.getAttribute("data-suggestion"),
  );

test("suggestions append to the draft without reading, sending, or changing modes", () => {
  const { el, chat, input, type, click } = panel({ mode: "agent" });
  expect(suggestions(el)).toEqual(["summary", "checklist", "compare"]);
  type("Existing text  ");
  click("[data-suggestion=checklist]");
  expect(input.value).toBe("Existing text  \nsuggest_checklist");
  expect(document.activeElement).toBe(input);
  expect(chat.read).not.toHaveBeenCalled();
  expect(chat.listRefs).not.toHaveBeenCalled();
  expect(chat.setMode).not.toHaveBeenCalled();
  expect(chat.ask).not.toHaveBeenCalled();
  click("[data-send]");
  expect(chat.ask).toHaveBeenCalledWith(input.value, "agent");
});

test("an untouched page summary draft runs the fixed flow only on send; edits are questions", () => {
  const { chat, input, type, click } = panel({ mode: "agent" });
  click("[data-suggestion=summary]");
  expect(input.value).toBe("summarize_page");
  expect(chat.summarize).not.toHaveBeenCalled();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(chat.summarize).toHaveBeenCalledOnce();
  expect(chat.ask).not.toHaveBeenCalled();
  type("Explain the last sentence");
  click("[data-suggestion=summary]");
  click("[data-send]");
  expect(chat.ask).toHaveBeenCalledWith("Explain the last sentence\nsummarize_page", "agent");
  expect(chat.setMode).not.toHaveBeenCalled();
});

test("compare first picks another tab, then prepares a table only after access succeeds", async () => {
  const { el, chat, input, type, click, set } = panel();
  type("Costs");
  click("[data-suggestion=compare]");
  await vi.waitFor(() => expect(el.querySelector("[data-tab]")).not.toBeNull());
  expect(input.value).toBe("Costs");
  chat.toggleRef.mockResolvedValueOnce(false);
  click("[data-tab]");
  await Promise.resolve();
  flush();
  expect(input.value).toBe("Costs");
  chat.toggleRef.mockImplementationOnce(async () => {
    set((s) => {
      s.refs = [other];
    });
    return true;
  });
  click("[data-tab]");
  await vi.waitFor(() => expect(input.value).toBe("Costs\nsuggest_table"));
  expect(el.querySelector("[data-picker]")).toBeNull();
  expect(suggestions(el)).toEqual(["table", "differences", "conclusions"]);
  expect(chat.setMode).not.toHaveBeenCalled();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(chat.read).not.toHaveBeenCalled();
  click("[data-send]");
  expect(chat.ask).toHaveBeenCalledWith("Costs\nsuggest_table", "qa");
});

test.each(["cancel", "new chat"])(
  "a late comparison choice cannot change the draft after %s",
  async (action) => {
    const { el, chat, input, type, click, set } = panel();
    const pending = Promise.withResolvers<boolean>();
    chat.toggleRef.mockReturnValueOnce(pending.promise);
    click("[data-suggestion=compare]");
    await vi.waitFor(() => expect(el.querySelector("[data-tab]")).not.toBeNull());
    click("[data-tab]");
    if (action === "cancel")
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    else click("[data-new-chat]");
    flush();
    if (action === "new chat") type("Keep this");
    set((s) => {
      s.refs = [other];
    });
    flush();
    pending.resolve(true);
    await pending.promise;
    flush();
    expect(input.value).toBe(action === "new chat" ? "Keep this" : "");
    expect(chat.ask).not.toHaveBeenCalled();
  },
);

test("suggestions use only added excerpts and do not put the page's words in the draft", () => {
  const { el, chat, click, set, input } = panel({ includePage: false, selection: excerpt });
  expect(suggestions(el)).toEqual([]);
  expect(el.querySelector("[data-add-excerpt]")).not.toBeNull();
  expect(chat.addSelection).not.toHaveBeenCalled();
  set((s) => {
    s.excerpts = [excerpt];
  });
  flush();
  expect(suggestions(el)).toEqual(["explain", "translate", "points"]);
  click("[data-suggestion=explain]");
  expect(input.value).toBe("suggest_explain");
  set((s) => {
    s.excerpts.push({ ...excerpt, n: 2 });
    s.includePage = true;
    s.refs = [other];
  });
  flush();
  expect(suggestions(el)).toEqual(["contrast", "merge", "common"]);
  expect(chat.ask).not.toHaveBeenCalled();
});

test("quick actions collapse after an answer and close on pick", () => {
  const { el, click, input, chat } = panel({ messages: [answer({ status: "done" })] });
  expect(suggestions(el)).toEqual([]);
  click("[data-popup=quick] button");
  expect(suggestions(el)).toEqual(["summary", "checklist", "compare"]);
  click("[data-suggestion=checklist]");
  expect(input.value).toBe("suggest_checklist");
  expect(suggestions(el)).toEqual([]);
  expect(document.activeElement).toBe(input);
  expect(chat.ask).not.toHaveBeenCalled();
});

test.each<Partial<ChatState>>([
  { sending: true },
  { addingFiles: true },
  { capturing: true },
  { messages: [answer({ status: "waiting" })] },
  { messages: [answer({ status: "running" })] },
  { recording: { id: "draft" } },
  { access: "needs-grant" },
  { access: "denied" },
  { access: "unsupported" },
  { access: "checking" },
  { target: null },
  { doc: { status: "failed", reason: "unsupported" } },
  { refs: [{ ...other, access: "needs-grant" }] },
])("unavailable actions stay hidden for %j", (state) => {
  const { el, type } = panel(state);
  type("Draft");
  expect(el.querySelector("[data-suggestion],[data-popup=quick],[data-summarize]")).toBeNull();
});

test("extraction starts without a provider and never sends the existing question or changes mode", () => {
  const { click, chat, type, input, el } = panel({ mode: "agent" }, modelsRead([]));
  type("Do not send me");
  expect(chat.extractMarkdown).not.toHaveBeenCalled();
  click("[data-extract]");
  expect(chat.extractMarkdown).toHaveBeenCalledOnce();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(chat.setMode).not.toHaveBeenCalled();
  expect(input.value).toBe("Do not send me");
  expect(el.querySelector("[data-document-reader]")).toBeNull();
});

test("the local action on an empty page starts extraction without filling a suggestion", () => {
  const { chat, click, input, el } = panel();
  click("[data-extract-article]");
  expect(chat.extractMarkdown).toHaveBeenCalledOnce();
  expect(input.value).toBe("");
  expect(suggestions(el)).toEqual(["summary", "checklist", "compare"]);
});

test("opening a result does not attach it, and a late click cannot reopen it over a new chat", async () => {
  const ref = { id: "saved", name: "Article.md", chars: 5, sections: 1, kind: "extract" as const };
  const file = {
    ref,
    page,
    documentId: "doc",
    snapshotId: "hash",
    sections: [
      { id: "s", title: "Intro", text: "Hello", anchor: { start: "Hello", end: "Hello" } },
    ],
    markdown: "# Title\n\nHello\n",
  };
  const result = answer({ status: "done" }, "qa", [{ type: "data-markdown", data: ref }]);
  if ("turn" in result.metadata) result.metadata.markdownTask = "extract";
  const { chat, click, type, input, el } = panel({ conversationId: "old", messages: [result] });
  chat.loadMarkdown.mockResolvedValue(file);
  type("Draft");
  click("[data-document-open]");
  await vi.waitFor(() => expect(el.querySelector("[data-document-reader]")).not.toBeNull());
  expect(chat.attachMarkdown).not.toHaveBeenCalled();
  click("[data-document-reader] [data-document-attach]");
  await vi.waitFor(() => expect(el.querySelector("[data-document-reader]")).toBeNull());
  expect(chat.attachMarkdown).toHaveBeenCalledWith(file);
  expect(input.value).toBe("Draft");
  expect(chat.ask).not.toHaveBeenCalled();
  const late = Promise.withResolvers<typeof file>();
  chat.loadMarkdown.mockReturnValueOnce(late.promise);
  click("[data-document-open]");
  click("[data-new-chat]");
  late.resolve(file);
  await late.promise;
  flush();
  expect(el.querySelector("[data-document-reader]")).toBeNull();
});

test("composing and Shift+Enter keep the draft; only a receipt clears the submitted text", async () => {
  const { el, chat, input, type, click } = panel({ includePage: false });
  type("What is MVCC?");
  const enter = (options: KeyboardEventInit) =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...options }));
  enter({ isComposing: true });
  enter({ shiftKey: true });
  expect(chat.ask).not.toHaveBeenCalled();
  chat.ask.mockResolvedValueOnce(false);
  enter({});
  await Promise.resolve();
  flush();
  expect(input.value).toBe("What is MVCC?");
  click("[data-mode-menu]");
  click("[data-mode=agent]");
  expect(el.querySelector("[data-mode-menu]")?.textContent).toContain("mode_agent");
  click("[data-send]");
  expect(chat.ask).toHaveBeenLastCalledWith("What is MVCC?", "agent");
  await vi.waitFor(() => expect(input.value).toBe(""));
});

test("a receipt never clears a newer draft, including the same words after switching chats", async () => {
  const { click, type, input, chat } = panel();
  let accept = () => {};
  chat.ask.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = () => resolve(true);
    }),
  );
  type("What is MVCC?");
  click("[data-send]");
  click("[data-new-chat]");
  expect(input.value).toBe("");
  type("What is MVCC?");
  accept();
  await Promise.resolve();
  flush();
  expect(input.value).toBe("What is MVCC?");
});

test("a summary uses its own action even in Agent mode and shows live group progress", () => {
  const { click, chat, set, el } = panel({ mode: "agent" });
  click("[data-summarize]");
  expect(chat.summarize).toHaveBeenCalledOnce();
  expect(chat.ask).not.toHaveBeenCalled();
  set((s) => {
    s.messages = [answer({ status: "running" }, "qa")];
    s.streaming = { messageId: "reply", progress: { done: 1, total: 3 } };
  });
  flush();
  expect(el.textContent).toContain("summary_progress 1,3");
  set((s) => {
    s.streaming = { messageId: "reply", progress: { done: 2, total: 3 } };
  });
  flush();
  expect(el.textContent).toContain("summary_progress 2,3");
});

test("the sent page is fixed while the current page and citation destination react to tab changes", async () => {
  const source = {
    ...page,
    label: 1,
    snapshotId: "snapshot",
    chunkId: "c1",
    documentId: "doc",
    excerpt: "isolation",
    anchor: { start: "isolation", end: "isolation" },
  };
  const { el, click, set, chat } = panel({
    conversationId: "one",
    hasEarlier: true,
    messages: [
      {
        id: "question",
        role: "user",
        metadata: { createdAt: 1, mode: "agent", windowId: 1 },
        parts: [
          { type: "text", text: "Compare" },
          { type: "data-page", data: page },
        ],
      },
      answer({ status: "done" }, "agent", [
        { type: "data-sources", data: [source] },
        { type: "text", text: "See [1](cite:1)" },
      ]),
    ],
  });
  await vi.waitFor(() =>
    expect(el.querySelector("[data-cite]")?.getAttribute("title")).toContain("cite_page"),
  );
  click("[data-messages] > button");
  expect(chat.loadEarlier).toHaveBeenCalledOnce();
  set((s) => {
    s.target = { tabId: 2, title: "MySQL", url: "https://dev.mysql.com/" };
  });
  flush();
  expect(el.querySelector("[data-page-title]")?.textContent).toBe("MySQL");
  expect(el.querySelector("[data-role=user]")?.textContent).toContain(page.title);
  expect(el.querySelector("[data-role=user]")?.textContent).toContain("mode_agent");
  expect(el.querySelector("[data-cite]")?.getAttribute("title")).toContain("cite_switch");
  chat.openCitation.mockResolvedValue({ fallback: "content-changed", excerpt: source.excerpt });
  click("[data-cite]");
  expect(chat.openCitation).toHaveBeenCalledWith(source);
  click("[data-new-chat]");
  await Promise.resolve();
  flush();
  expect(el.querySelector("[data-fallback]")).toBeNull();
});

test.each([
  ["cut-off", "answer_cut_off"],
  ["steps", "answer_steps"],
  ["full", "answer_full"],
  ["no-tools", "no_tools"],
  ["error", "answer_empty"],
] as const)("failure %s explains the applicable next action", (kind, key) => {
  const { el, chat, click } = panel({ messages: [answer({ status: "failed", kind })] });
  expect(el.querySelector("[data-message=failed]")?.textContent).toContain(key);
  expect(!!el.querySelector("[data-resume]")).toBe(kind === "steps");
  if (kind === "full") {
    click("[data-message=failed] button");
    expect(chat.newConversation).toHaveBeenCalledOnce();
  }
});

test("a failed answer shows the provider's own words, and why it was cut off", () => {
  const call = {
    model: "Test / main-model",
    outcome: "success" as const,
    usage: { inputTokens: 10, outputTokens: 1500, cachedInputTokens: null },
    firstTokenMs: null,
    totalMs: 1,
    error: null,
  };
  const shown = (turn: TurnState, finish: "length" | "content-filter") => {
    const message = answer(turn, "qa");
    const { el } = panel({
      messages: [{ ...message, metadata: { ...message.metadata, calls: [{ ...call, finish }] } }],
    });
    const text = el.querySelector("[data-message=failed]")?.textContent;
    dispose();
    return text;
  };
  const error = { kind: "bad-request", status: 400, retryAfterMs: null, message: "no such model" };
  const failed = { status: "failed", kind: "error", error } as TurnState;
  expect(shown(failed, "length")).toContain("error_bad_request400 no such model");
  const cut = { status: "failed", kind: "cut-off" } as const;
  expect(shown(cut, "length")).toContain("answer_cut_offlength, 1500 output tokens");
  expect(shown(cut, "content-filter")).toContain("answer_filteredcontent-filter, 1500");
});

test("unsupported tools disable Agent, not Q&A suggestions or settings", () => {
  const { el, click, chat } = panel({ mode: "agent", toolSupport: false });
  click("[data-mode-menu]");
  expect(el.querySelector("[data-mode=agent]:disabled")?.textContent).toContain("no_tools");
  expect(suggestions(el)).toEqual(["summary", "checklist", "compare"]);
  expect(el.querySelector("[data-mode=qa]")?.getAttribute("aria-checked")).toBe("true");
  expect(el.querySelector("[data-no-tools]")?.textContent).toContain("no_tools_named test");
  click("[data-no-tools] button");
  expect(el.querySelector("[data-model-list]")).not.toBeNull();
  click("[data-suggestion=checklist]");
  expect(chat.ask).not.toHaveBeenCalled();
  click("[data-send]");
  expect(chat.ask).toHaveBeenCalledWith("suggest_checklist", "qa");
});

const two = () => {
  const other = testProvider({
    id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
    name: "Gateway",
    models: [testModel("vendor/fast"), testModel("plain")],
  });
  return modelsRead([testProvider(), other], undefined, {
    [other.id]: {
      keys: {},
      models: {
        "vendor/fast": { ok: true, toolCalls: false, testedAt: 1 },
        plain: { ok: false, error: "HTTP 404", testedAt: 1 },
      },
    },
  });
};

test("the picker groups by maker, orders versions naturally and filters by channel and original ID", () => {
  const duplicate = (id: string) =>
    testModel(id, {
      prefs: { ...testModel().prefs, displayName: "Daily" },
    });
  const read = modelsRead([
    testProvider({ models: [duplicate("openai/gpt-5.9"), testModel("claude-opus-4")] }),
    testProvider({
      id: "second",
      name: "Gateway",
      models: [duplicate("openai/gpt-5.10"), testModel("plain")],
    }),
  ]);
  const { el, click } = panel({}, read);
  click("[data-model-menu]");
  const ids = () =>
    [...el.querySelectorAll("[data-model]")].map((row) => row.getAttribute("data-model"));
  expect(ids()).toEqual(["claude-opus-4", "openai/gpt-5.10", "openai/gpt-5.9", "plain"]);
  const row = el.querySelector('[data-model="openai/gpt-5.10"]');
  expect(row?.textContent).toContain("Daily");
  expect(row?.textContent).toContain("Gateway / openai/gpt-5.10");
  const search = el.querySelector<HTMLInputElement>("[data-model-list] input");
  if (!search) throw Error("missing search");
  for (const [query, expected] of [
    ["anthropic", ["claude-opus-4"]],
    ["DAILY", ["openai/gpt-5.10", "openai/gpt-5.9"]],
    ["gateway 5.10", ["openai/gpt-5.10"]],
  ] as const) {
    search.value = query;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(ids()).toEqual(expected);
  }
});

test("a thousand models stay windowed and keyboard focus follows the selection across windows", () => {
  const models = Array.from({ length: 1000 }, (_, i) => testModel(`entry-${i}`));
  const { el, click } = panel(
    {},
    modelsRead([testProvider({ models })], {
      selected: { provider: PROVIDER_ID, model: "entry-890" },
      effort: {},
    }),
  );
  expect(el.querySelector("[role=option]")).toBeNull();
  click("[data-model-menu]");
  expect(el.querySelectorAll("[role=option]").length).toBeLessThan(25);
  expect(document.activeElement?.getAttribute("data-model")).toBe("entry-890");
  for (const [key, model] of [
    ["End", "entry-999"],
    ["Home", "entry-0"],
    ["ArrowDown", "entry-1"],
  ] as const) {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
    expect(document.activeElement?.getAttribute("data-model")).toBe(model);
    expect(el.querySelectorAll("[role=option]").length).toBeLessThan(25);
  }
});

test("the picker only offers the model's actual reasoning levels plus the provider default", () => {
  const ref = { provider: PROVIDER_ID, model: "test" };
  const read = (efforts: ("none" | "xhigh" | "max")[]) =>
    modelsRead([testProvider({ models: [testModel("test", { info: { efforts } })] })], {
      selected: ref,
      effort: { [`${PROVIDER_ID}/test`]: "high" },
    });
  const { el, click, chat, updateModels } = panel({}, read(["none", "xhigh", "max"]));
  click("[data-model-menu]");
  expect(
    [...el.querySelectorAll("[data-effort]")].map((button) => button.getAttribute("data-effort")),
  ).toEqual(["default", "none", "xhigh", "max"]);
  expect(el.querySelector('[data-effort="default"]')?.getAttribute("aria-checked")).toBe("true");
  click('[data-effort="xhigh"]');
  expect(chat.setEffort).toHaveBeenCalledWith(ref, "xhigh");
  updateModels(read([]));
  expect(el.querySelector("[data-effort]")).toBeNull();
});

test("the model menu marks Q&A-only and failed models and picks the correct channel", () => {
  const { el, click, chat } = panel({}, two());
  click("[data-model-menu]");
  const fast = el.querySelector('[data-model="vendor/fast"]');
  expect(fast?.textContent).toContain("menu_qa_only");
  expect(el.querySelector('[data-model="plain"]')?.textContent).toContain("menu_test_failed");
  expect(el.querySelector('[data-model="test"]')?.getAttribute("aria-selected")).toBe("true");
  click('[data-model="vendor/fast"]');
  expect(chat.selectModel).toHaveBeenCalledWith({
    provider: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
    model: "vendor/fast",
  });
  expect(el.querySelector("[data-model-list]")).toBeNull();
});

test("opened from the keyboard, focus lands on the checked model; arrows move and Escape returns", () => {
  const { el } = panel({}, two());
  const trigger = el.querySelector<HTMLButtonElement>("[data-model-menu]");
  trigger?.focus();
  trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  flush();
  expect(document.activeElement?.getAttribute("data-model")).toBe("test");
  const key = (name: string) => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true }),
    );
    flush();
  };
  key("ArrowDown");
  expect(document.activeElement?.getAttribute("data-model")).toBe("vendor/fast");
  key("ArrowUp");
  key("ArrowUp");
  expect(document.activeElement?.hasAttribute("data-manage-models")).toBe(true);
  key("Escape");
  expect(el.querySelector("[data-model-list]")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("reasoning effort is chosen in the menu and shown on the button; arrows change it", () => {
  const { el, click, chat, updateModels } = panel();
  click("[data-model-menu]");
  click('[data-effort="medium"]');
  const ref = { provider: PROVIDER_ID, model: "test" };
  expect(chat.setEffort).toHaveBeenCalledWith(ref, "medium");
  updateModels(
    modelsRead(undefined, { selected: ref, effort: { [`${PROVIDER_ID}/test`]: "medium" } }),
  );
  expect(el.querySelector("[data-model-menu]")?.textContent).toContain("effort_medium");
  const medium = el.querySelector<HTMLElement>('[data-effort="medium"]');
  expect(medium?.getAttribute("aria-checked")).toBe("true");
  medium?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(chat.setEffort).toHaveBeenLastCalledWith(ref, "high");
  const noReasoning = testProvider({
    models: [testModel("test", { prefs: { ...testModel().prefs, reasoning: "no" } })],
  });
  updateModels(
    modelsRead([noReasoning], { selected: ref, effort: { [`${PROVIDER_ID}/test`]: "medium" } }),
  );
  expect(el.querySelector("[data-effort]")).toBeNull();
  expect(el.querySelector("[data-model-menu]")?.textContent).not.toContain("effort_medium");
});

test("a model chosen in settings updates the menu button", () => {
  const { el, updateModels } = panel({}, two());
  expect(el.querySelector("[data-model-menu]")?.textContent).toContain("test");
  const read = two();
  if (read.status !== "ok") throw Error("unreadable");
  updateModels({
    ...read,
    choice: {
      selected: { provider: read.settings.providers[1]?.id ?? "", model: "plain" },
      effort: {},
    },
  });
  expect(el.querySelector("[data-model-menu]")?.textContent).toContain("plain");
});

test("without a usable model the button asks to choose one, sending is off and settings are one click away", () => {
  const { el, click, type, chat } = panel({}, modelsRead([]));
  expect(el.querySelector("[data-suggestion],[data-summarize]")).toBeNull();
  expect(el.querySelector("[data-model-menu]")?.textContent).toContain("menu_choose");
  type("question");
  expect(el.querySelector<HTMLButtonElement>("[data-send]")?.disabled).toBe(true);
  click("[data-no-model] button");
  expect(chat.connectModel).toHaveBeenCalledOnce();
  click("[data-toggle-settings]");
  click("[data-model-menu]");
  click("[data-manage-models]");
  expect(openOptions).toHaveBeenCalledTimes(2);
});

test.each(["returned", "changed", "edited"])(
  "first connection preserves the draft and never sends it: %s",
  async (result) => {
    const { el, click, type, input, chat, updateModels } = panel(
      { excerpts: [excerpt] },
      modelsRead([]),
    );
    const pending = Promise.withResolvers<boolean>();
    chat.connectModel.mockReturnValueOnce(pending.promise);
    type("private question");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    click("[data-no-model] button");
    if (result === "edited") type("new question");
    input.blur();
    updateModels(modelsRead());
    pending.resolve(result !== "changed");
    await pending.promise;
    flush();
    expect(chat.connectModel.mock.calls[0]?.[0].aborted).toBe(result === "edited");
    expect(document.activeElement === input).toBe(result === "returned");
    expect(input.value).toBe(result === "edited" ? "new question" : "private question");
    expect(el.querySelector("[data-excerpt]")).not.toBeNull();
    expect(chat.ask).not.toHaveBeenCalled();
  },
);

test("history groups by local date and deletion of an active conversation warns before stopping it", async () => {
  const now = new Date();
  const history = (["running", "waiting", "interrupted"] as const).map((status, i) => ({
    id: `id-${i}`,
    host: "postgresql.org",
    status,
    title: `Isolation ${i}`,
    updatedAt: new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime(),
  }));
  const { el, click, chat } = panel({ history });
  click("[data-history]");
  await vi.waitFor(() => expect(el.querySelectorAll("[data-conversation]")).toHaveLength(3));
  for (const name of ["today", "yesterday", "earlier", "running", "waiting", "interrupted"]) {
    expect(el.textContent).toContain(`history_${name}`);
  }
  click("[data-conversation=id-0] [data-delete-chat]");
  expect(chat.deleteConversation).not.toHaveBeenCalled();
  expect(el.textContent).toContain("history_delete_active");
  click("[data-confirm-delete]");
  expect(chat.deleteConversation).toHaveBeenCalledWith("id-0");
  click("[data-conversation=id-2] [data-open-chat]");
  expect(chat.selectConversation).toHaveBeenCalledWith("id-2");
  expect(chat.closeHistory).toHaveBeenCalledOnce();
});

test("300 chats are navigable in bounded pages, even after the last page is deleted", async () => {
  const history = Array.from({ length: 300 }, (_, i) => ({
    id: `id-${i}`,
    title: `Question ${i}`,
    host: "",
    status: "" as const,
    updatedAt: 300 - i,
  }));
  const { click, el, set } = panel({ history });
  click("[data-history]");
  const rows = () => el.querySelectorAll("[data-conversation]");
  await vi.waitFor(() => expect(rows()).toHaveLength(50));
  for (let i = 1; i <= 5; i++) {
    click("[data-history-older]");
    expect(rows()).toHaveLength(50);
    expect(rows()[0]?.getAttribute("data-conversation")).toBe(`id-${i * 50}`);
  }
  set((s) => {
    s.history = history.slice(0, 250);
  });
  flush();
  expect(rows()[0]?.getAttribute("data-conversation")).toBe("id-200");
  click("[data-history-newer]");
  expect(rows()[0]?.getAttribute("data-conversation")).toBe("id-150");
});

test("pending reads show the default part and are not stopped until their turn stops", () => {
  const calls = [1, 2].map((tabId) => ({
    type: "tool-read_tab" as const,
    toolCallId: `read-${tabId}`,
    state: "input-available" as const,
    input: { tabId },
  }));
  const { el, click, set } = panel({ messages: [answer({ status: "running" }, "agent", calls)] });
  click("[data-steps=group]");
  const rows = () => [...el.querySelectorAll("[data-step]")];
  expect(rows()).toHaveLength(2);
  for (const row of rows()) {
    expect(row.textContent).not.toContain("step_stopped");
    expect(row.textContent).toContain("step_read");
    expect(row.textContent).not.toContain("step_read_done");
    expect(row.textContent).toContain("step_part 1");
  }
  expect(el.querySelectorAll("[data-step] .shimmer")).toHaveLength(1);
  set((draft) => {
    draft.messages = [answer({ status: "stopped" }, "agent", calls)];
  });
  flush();
  expect(rows()).toHaveLength(2);
  for (const row of rows()) expect(row.textContent).toContain("step_stopped");
});

test("two pending reads can each be allowed or skipped without expanding the steps", () => {
  const reply = answer({ status: "waiting" }, "agent", []);
  for (const reason of ["grant", "load"] as const) {
    reply.parts.push(
      { type: "data-approval", data: { ...page, reason, toolCallId: reason } },
      {
        type: "tool-read_tab",
        toolCallId: reason,
        state: "approval-requested",
        input: { tabId: 3 },
        approval: { id: `approval-${reason}` },
      },
    );
  }
  const { el, chat, click, set } = panel({ messages: [reply] });
  expect(el.querySelectorAll("[data-allow]")).toHaveLength(2);
  expect(el.querySelector("[data-step]")).toBeNull();
  expect(el.textContent).toContain("postgresql.org");
  expect(el.textContent).toContain("load_tab");
  click("[data-allow=grant]");
  expect(chat.decide).toHaveBeenCalledWith("reply", "approval-grant", true);
  set((s) => {
    s.messages = [
      answer({ status: "waiting" }, "agent", [
        {
          type: "tool-read_tab",
          toolCallId: "grant",
          state: "approval-responded",
          input: { tabId: 3 },
          approval: { id: "approval-grant", approved: true },
        },
        ...reply.parts.slice(2),
      ]),
    ];
  });
  flush();
  expect(el.querySelectorAll("[data-allow]")).toHaveLength(1);
  expect(el.querySelector("[data-working]")).toBeNull();
  click("[data-steps]");
  expect(el.querySelectorAll("[data-step]")[1]?.textContent).toContain("step_waiting");
  click("[data-skip=load]");
  expect(chat.decide).toHaveBeenCalledWith("reply", "approval-load", false);
  click("[data-stop]");
  expect(chat.stop).toHaveBeenCalledOnce();
});

test("tool output is fetched only for the expanded step and is inert text", () => {
  const reply = answer({ status: "done" }, "agent", [
    {
      type: "tool-read_tab",
      toolCallId: "read",
      state: "output-available",
      input: { tabId: 3 },
      output: "",
    },
    { type: "text", text: "done" },
  ]);
  const { el, click, chat } = panel({ messages: [reply] });
  chat.toolOutput.mockReturnValue("<img src=example>");
  click("[data-steps]");
  expect(chat.toolOutput).not.toHaveBeenCalled();
  click("[data-step]");
  expect(chat.toolOutput).toHaveBeenCalledWith("reply", "read");
  expect(el.querySelector("[data-step-detail]")?.textContent).toContain("<img src=example>");
  expect(el.querySelector("[data-step-detail] img")).toBeNull();
  click("[data-steps]");
  expect(el.querySelector("[data-step-detail]")).toBeNull();
});

test("a long tool result paints in slices, exposes every character and cancels work on collapse", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const reply = answer({ status: "done" }, "agent", [
      {
        type: "tool-read_tab",
        toolCallId: "read",
        state: "output-available",
        input: { tabId: 3 },
        output: "",
      },
      { type: "text", text: "done" },
    ]);
    const { el, click, chat } = panel({ messages: [reply] });
    const output = "只看到查询开始时已经提交的数据。\n".repeat(1000).slice(0, 16000);
    const visible = () => el.querySelector("[data-step-detail]")?.textContent || "";
    chat.toolOutput.mockReturnValue(output);
    click("[data-steps]");
    click("[data-step]");
    expect(visible().length).toBeGreaterThan(0);
    expect(visible().length).toBeLessThan(output.length);
    for (let i = 0; i < 30 && visible().length < output.length; i++) {
      vi.advanceTimersToNextFrame();
      flush();
    }
    expect(visible()).toBe(output);
    click("[data-step]");
    click("[data-step]");
    expect(vi.getTimerCount()).toBe(1);
    click("[data-steps]");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("only a fixed summary marks the opening paragraph for a following list", async () => {
  const user: ChatMessage = {
    id: "request",
    role: "user",
    parts: [{ type: "text", text: "Summarize" }],
    metadata: { mode: "qa", kind: "summary", windowId: 1, createdAt: 0 },
  };
  const reply = (text: string, mode: Mode = "qa") =>
    answer({ status: "done" }, mode, [{ type: "text", text }]);
  const text = "Overview\n\n- Point";
  const { el, set } = panel({ messages: [reply(text)] });
  await vi.waitFor(() => expect(el.querySelector("ul li")?.textContent).toBe("Point"));
  expect(el.querySelector(".summary-body")).toBeNull();
  set((draft) => {
    draft.messages = [user, reply(text)];
  });
  flush();
  expect(el.querySelector(".summary-body > .md-paragraph:first-child + ul")).not.toBeNull();
  set((draft) => {
    draft.messages = [user, reply("# Heading\n\n1. Point")];
  });
  flush();
  expect(el.querySelector(".summary-body > p + ol")).not.toBeNull();
  expect(el.querySelector(".summary-body > .md-paragraph")).toBeNull();
  set((draft) => {
    draft.messages = [user, reply(text, "agent")];
  });
  flush();
  expect(el.querySelector(".summary-body")).toBeNull();
});

test("the last Markdown stays mounted when work collapses; copy excludes intermediate text", () => {
  const parts: ChatMessage["parts"] = [
    { type: "text", text: "plan" },
    { type: "reasoning", state: "done", text: "private" },
    { type: "text", text: "result" },
  ];
  const { el, set, click } = panel({ messages: [answer({ status: "running" }, "agent", parts)] });
  const final = el.querySelector('[data-part="2"]');
  expect(final).not.toBeNull();
  expect(el.querySelector("[data-steps]")).toBeNull();
  expect(el.querySelector("[data-working]")).not.toBeNull();
  set((draft) => {
    draft.messages = [answer({ status: "done" }, "agent", parts)];
  });
  flush();
  expect(el.querySelector('[data-part="2"]')).toBe(final);
  expect(el.querySelector('[data-part="0"]')).toBeNull();
  expect(el.querySelector("[data-steps]")?.textContent).toContain("work_processed");
  expect(el.querySelector("[data-working]")).toBeNull();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  click('[aria-label="copy_answer"]');
  expect(copy).toHaveBeenCalledWith("result");
});

test("streaming preview follows the last line; a manually opened thought stays open on stop", () => {
  const thought = { type: "reasoning", state: "streaming", text: "first\nlatest\n" } as const;
  const { el, set, click } = panel({
    messages: [answer({ status: "running" }, "agent", [thought])],
  });
  expect(el.querySelector("[data-thought]")?.textContent).toContain("latest");
  expect(el.textContent).not.toContain("first");
  click("[data-thought]");
  set((draft) => {
    draft.messages = [answer({ status: "stopped" }, "agent", [thought])];
  });
  flush();
  expect(el.textContent).toContain("first");
  expect(el.querySelector(".shimmer")).toBeNull();
});

test("QA thinking replaces the running line, then stays collapsed above the answer", () => {
  const thought = { type: "reasoning", text: "plain [1]", state: "streaming" } as const;
  const { el, set } = panel({ messages: [answer({ status: "running" }, "qa", [thought])] });
  expect(el.textContent).toContain("plain [1]");
  expect(el.textContent).not.toContain("answer_running");
  set((draft) => {
    draft.messages = [
      answer({ status: "done" }, "qa", [
        { ...thought, state: "done" },
        { type: "text", text: "final" },
      ]),
    ];
  });
  flush();
  expect(el.textContent).not.toContain("plain [1]");
  expect(el.querySelector("[data-thought]")?.getAttribute("aria-expanded")).toBe("false");
  expect(el.querySelector("[data-steps]")).toBeNull();
});

test("closing 20 panels with an open streaming thought releases both clocks", () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    for (let cycle = 0; cycle < 20; cycle++) {
      const { click } = panel({
        messages: [
          answer({ status: "running" }, "agent", [
            { type: "reasoning", text: "checking", state: "streaming" },
          ]),
        ],
      });
      click("[data-thought]");
      expect(vi.getTimerCount()).toBe(2);
      dispose();
      dispose = () => {};
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("a saved duration survives restoration and trimming separates groups", () => {
  const thought = { type: "reasoning", text: "inspect", state: "done" } as const;
  const reply = answer({ status: "done" }, "agent", [
    thought,
    { type: "data-trimmed", data: null },
    thought,
    { type: "text", text: "ok" },
  ]);
  if ("turn" in reply.metadata) reply.metadata.work = { activeMs: 65000, thoughts: [1100, 61000] };
  const { el, click } = panel({ messages: [reply] });
  expect(el.textContent).toContain("work_done 1work_minute 5work_second");
  click("[data-steps=work]");
  expect(el.textContent).toContain("work_trimmed");
  expect(el.querySelectorAll("[data-thought]")).toHaveLength(2);
  expect(el.textContent).toContain("thought_duration 2");
  expect(el.textContent).toContain("thought_duration 61");
});

test("a step names the page it read, not one the same tab showed for an earlier question", () => {
  const source = (label: number, title: string) => ({
    label,
    title,
    tabId: 7,
    url: `https://page.test/${label}`,
    documentId: `d${label}`,
    snapshotId: `s${label}`,
    chunkId: "c1",
    anchor: { start: "a", end: "b" },
    excerpt: "a",
  });
  const { el, click } = panel({
    messages: [
      answer({ status: "done" }, "agent", [
        { type: "data-sources", data: [source(1, "Old page"), source(2, "New page")] },
        {
          type: "tool-read_tab",
          input: { tabId: 7 },
          toolCallId: "read",
          state: "output-available",
          output: "<page>\n[2] text\n</page>",
        },
        { type: "text", text: "ok" },
      ]),
    ],
  });
  click("[data-steps=work]");
  expect(el.querySelector("[data-step]")?.textContent).toContain("New page");
});

test("a failed call without a final answer opens to an inert error detail", () => {
  const { el, click } = panel({
    messages: [
      answer({ status: "failed", kind: "error" }, "agent", [
        {
          type: "tool-list_tabs",
          input: {},
          toolCallId: "bad",
          state: "output-error",
          errorText: "<b>problem</b>",
        },
      ]),
    ],
  });
  expect(el.querySelector("[data-step]")?.textContent).toContain("step_failed");
  click("[data-step]");
  expect(el.querySelector("[data-step-detail]")?.textContent).toBe("<b>problem</b>");
});

test.each(["agent", "qa"] as const)(
  "only the last interrupted %s answer can be resumed",
  (mode) => {
    const last = answer({ status: "interrupted" }, mode);
    const { el, click, chat } = panel({ messages: [{ ...last, id: "old" }, last] });
    expect(el.querySelectorAll("[data-resume]")).toHaveLength(1);
    expect(el.querySelector("[data-resume]")?.textContent).toContain(
      mode === "agent" ? "continue_answer" : "regenerate",
    );
    click("[data-resume]");
    expect(chat.resume).toHaveBeenCalledWith(last.id);
  },
);

test("a selected chapter offers follow-up questions and shows the recipient without sending", () => {
  const video = {
    ref: {
      key: "youtube:aaaaaaaaaaa:1",
      at: 1,
      revision: "test",
      documentId: "doc",
      tabId: 3,
      chapterIndex: 0,
    },
    text: "A first chapter",
    start: 0,
  };
  const { el, chat, click, input } = panel({ video });
  expect(el.querySelector("[data-summarize]")).toBeNull();
  expect(el.querySelector("[data-video-context]")?.textContent).toContain("0:00");
  click("[data-suggestion=detail]");
  expect(input.value).toContain("suggest_detail");
  expect(chat.ask).not.toHaveBeenCalled();
});
