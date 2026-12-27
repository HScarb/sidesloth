import type { ChatMessage, MarkdownRef, MarkdownTask, TurnState } from "@sidesloth/core";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Chat } from "../chat/chat";
import type { DraftFile } from "../chat/files";
import { DraftFiles } from "./Files";
import { MessageList } from "./MessageList";

const article: MarkdownRef = {
  id: "v1",
  kind: "extract",
  name: "Coastal notes.md",
  sections: 2,
  chars: 472,
  partial: "folded",
};

function answer(task: MarkdownTask, turn: TurnState, file?: MarkdownRef): ChatMessage {
  return {
    id: "answer",
    role: "assistant",
    metadata: {
      mode: "qa",
      createdAt: 1,
      updatedAt: 1,
      runId: "run",
      model: "selected-model",
      calls: [],
      markdownTask: task,
      turn,
    },
    parts: file ? [{ type: "data-markdown", data: file }] : [],
  };
}

let dispose: () => void;
beforeEach(() => {
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key, args) =>
    [key, args].join(" ").trim(),
  );
});
afterEach(() => {
  dispose();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

function mount(initial: ChatMessage, files: DraftFile[] = []) {
  const [messages, setMessages] = createSignal([initial]);
  const onDocument = vi.fn();
  const removeFiles = vi.fn();
  const chat = {
    state: {
      get messages() {
        return messages();
      },
      files,
    },
    file: vi.fn(async () => undefined),
    removeFiles,
  } as unknown as Chat;
  const el = document.body.appendChild(document.createElement("div"));
  const unmount = render(
    () => (
      <>
        <MessageList
          chat={chat}
          onCite={vi.fn()}
          onView={vi.fn()}
          onNew={vi.fn()}
          onChangeModel={vi.fn()}
          onDocument={onDocument}
        />
        <DraftFiles chat={chat} blocked={[]} onView={vi.fn()} onDocument={onDocument} />
      </>
    ),
    el,
  );
  dispose = () => {
    unmount();
    el.remove();
  };
  flush();
  const update = (message: ChatMessage) => {
    setMessages([message]);
    flush();
  };
  return { el, update, onDocument, removeFiles };
}

test.each(["extract", "supplement", "digest"] as const)(
  "%s shows its actual activity, then the saved file and counts",
  (kind) => {
    const { el, update } = mount(answer(kind, { status: "running" }));
    expect(el.textContent).toBe(`md_result_running_${kind}`);
    expect(el.querySelector("[data-document-result]")).toBeNull();
    const file = { ...article, kind, partial: undefined };
    update(answer(kind, { status: "done" }, file));
    expect(el.textContent).toContain(`md_result_${kind} 2,472`);
    expect(el.textContent).not.toContain("md_result_running");
    expect(el.textContent?.includes("selected-model")).toBe(kind !== "extract");
    expect(el.querySelector("[data-document-supplement]")).toBeNull();
  },
);

test("a folded excerpt offers independent preview, draft attachment and supplement actions", () => {
  const { el, onDocument } = mount(answer("extract", { status: "done" }, article));
  const result = el.querySelector("[data-document-result]");
  expect(result?.textContent).toContain("md_result_folded");
  const open = result?.querySelector<HTMLButtonElement>("[data-document-open]");
  expect(open?.textContent).toBe(article.name);
  expect(onDocument).not.toHaveBeenCalled();
  open?.click();
  result?.querySelector<HTMLButtonElement>("[data-document-attach]")?.click();
  result?.querySelector<HTMLButtonElement>("[data-document-supplement]")?.click();
  expect(onDocument.mock.calls).toEqual([["v1"], ["v1", "attach"], ["v1", "supplement"]]);
});

test.each(["login", "fallback", "truncated"] as const)(
  "%s explains the excerpt without offering to open folds",
  (partial) => {
    const { el } = mount(answer("extract", { status: "done" }, { ...article, partial }));
    expect(el.textContent).toContain(`md_result_${partial}`);
    expect(el.querySelector("[data-document-supplement]")).toBeNull();
  },
);

test("a stopped or failed task shows no file; only an empty supplement means nothing was added", () => {
  const { el, update } = mount(answer("extract", { status: "stopped" }, article));
  expect(el.textContent).toContain("message_stopped");
  expect(el.querySelector("[data-document-result]")).toBeNull();
  const empty = { status: "failed", kind: "error", pageError: "empty" } as const;
  update(answer("extract", empty));
  expect(el.querySelector("[data-error]")?.textContent).toBe("read_empty");
  update(answer("supplement", empty));
  expect(el.querySelector("[data-error]")?.textContent).toBe("md_result_unchanged");
  expect(el.querySelector("[data-document-result]")).toBeNull();
});

test("draft and sent copies open the original version, not the truncated upload", () => {
  const copy = {
    id: "upload",
    markdownId: article.id,
    name: article.name,
    kind: "text",
    mediaType: "text/plain",
    bytes: 5000,
    kept: 55,
  } as const;
  const ordinary = { ...copy, id: "ordinary", markdownId: undefined };
  const { el, onDocument, removeFiles } = mount(
    {
      id: "question",
      role: "user",
      metadata: { mode: "qa", windowId: 1, createdAt: 1 },
      parts: [
        { type: "data-file", data: copy },
        { type: "data-file", data: ordinary },
      ],
    },
    [
      { ...copy, url: null },
      { ...ordinary, url: null },
    ],
  );
  for (const selector of ["[data-file]", "[data-sent-file]"]) {
    const buttons = el.querySelectorAll<HTMLButtonElement>(`${selector} [data-document-open]`);
    expect(buttons).toHaveLength(1);
    expect(el.querySelector(selector)?.textContent).toContain("files_part 55");
    buttons[0]?.click();
  }
  el.querySelector<HTMLButtonElement>("[data-remove-file]")?.click();
  expect(removeFiles).toHaveBeenCalledExactlyOnceWith(["upload"]);
  expect(onDocument.mock.calls).toEqual([["v1"], ["v1"]]);
});
