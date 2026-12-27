// The whole panel over a scripted chat. A test file must mock ../chat/chat,
// ../platform/chat-store and ../platform/page-access before it calls panel().
import type { Mode } from "@sidesloth/core";
import { render } from "@solidjs/web";
import { createSignal, createStore, flush } from "solid-js";
import { expect, vi } from "vitest";
import { type Chat, createChat } from "../chat/chat";
import type { ChatState, CitationOutcome } from "../chat/types";
import type { ModelsRead } from "../platform/settings";
import { App } from "../ui/App";
import { modelsRead } from "./models";

export const page = {
  tabId: 3,
  title: "Transaction isolation",
  url: "https://postgresql.org/docs/",
};
export const other = {
  tabId: 4,
  title: "SQLite",
  url: "https://sqlite.org/",
  loaded: true,
  access: "granted" as const,
};

type Anything = (...args: unknown[]) => unknown;

export function panel(initial: Partial<ChatState> = {}, initialModels: ModelsRead = modelsRead()) {
  const [models, setModels] = createSignal(initialModels);
  const [state, set] = createStore<ChatState>({
    target: page,
    access: "granted",
    doc: { status: "idle" },
    messages: [],
    streaming: null,
    error: null,
    conversationId: null,
    hasEarlier: false,
    mode: "qa",
    toolSupport: undefined,
    includePage: true,
    refs: [],
    selection: null,
    excerpts: [],
    files: [],
    addingFiles: false,
    fileNotes: [],
    capturing: false,
    sending: false,
    history: [],
    ...initial,
  });
  const chat = {
    state,
    connectModel: vi.fn(async (_signal: AbortSignal) => true),
    models,
    selectModel: vi.fn<Anything>(),
    setEffort: vi.fn<Anything>(),
    ask: vi.fn(async (_text: string, _mode?: Mode) => true),
    summarize: vi.fn<Anything>(),
    extractMarkdown: vi.fn(async () => true),
    loadMarkdown: vi.fn<Chat["loadMarkdown"]>(),
    attachMarkdown: vi.fn<Chat["attachMarkdown"]>(async () => true),
    processMarkdown: vi.fn<Chat["processMarkdown"]>(async () => true),
    recordingRecipient: vi.fn(() => ({ label: "Test / model", recipient: "endpoint" })),
    draftSignal: new AbortController().signal,
    read: vi.fn<Anything>(),
    grant: vi.fn<Anything>(),
    listRefs: vi.fn(async () => [other]),
    toggleRef: vi.fn(async () => true),
    removeRef: vi.fn<Anything>(),
    activateRef: vi.fn<Anything>(),
    grantRef: vi.fn<Anything>(),
    stop: vi.fn<Anything>(),
    clearAll: vi.fn<Anything>(),
    openCitation: vi.fn<Anything>(),
    openExcerpt: vi.fn(async (): Promise<CitationOutcome> => "shown"),
    addSelection: vi.fn<Anything>(),
    removeExcerpt: vi.fn<Anything>(),
    addFiles: vi.fn(async () => undefined),
    removeFiles: vi.fn<Anything>(),
    capture: vi.fn<Anything>(),
    captureAll: vi.fn<Anything>(),
    cancelCapture: vi.fn<Anything>(),
    file: vi.fn(async (): Promise<Blob | undefined> => undefined),
    setMode: vi.fn((mode: Mode) =>
      set((s) => {
        s.mode = mode;
      }),
    ),
    setIncludePage: vi.fn((include: boolean) =>
      set((s) => {
        s.includePage = include;
      }),
    ),
    newConversation: vi.fn<Anything>(),
    selectConversation: vi.fn<Anything>(),
    loadEarlier: vi.fn<Anything>(),
    openHistory: vi.fn<Anything>(),
    closeHistory: vi.fn<Anything>(),
    deleteConversation: vi.fn<Anything>(),
    decide: vi.fn<Anything>(),
    resume: vi.fn<Anything>(),
    toolOutput: vi.fn<Anything>(),
    toolFailed: vi.fn<Anything>(),
    tabTitle: vi.fn<Anything>(),
  };
  vi.mocked(createChat).mockReturnValue(chat as unknown as Chat);
  const el = document.body.appendChild(document.createElement("div"));
  const unmount = render(() => <App />, el);
  const dispose = () => {
    unmount();
    el.remove();
  };
  flush();
  const click = (selector: string) => {
    const button = el.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).not.toBeNull();
    button?.click();
    flush();
  };
  const input = el.querySelector("textarea") as HTMLTextAreaElement;
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
  };
  const updateModels = (read: ModelsRead) => {
    setModels(() => read);
    flush();
  };
  return { dispose, el, set, chat, click, input, type, updateModels };
}
