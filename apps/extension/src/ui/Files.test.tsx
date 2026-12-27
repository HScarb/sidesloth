import type { ChatMessage, TurnState } from "@sidesloth/core";
import { defaultPrefs } from "@sidesloth/llm";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { DraftFile } from "../chat/files";
import { modelsRead, testModel, testProvider } from "../testing/models";
import { other, page, panel as renderPanel } from "../testing/panel";

vi.mock("../chat/chat", () => ({ createChat: vi.fn() }));
vi.mock("../platform/chat-store", () => ({ createChatStore: () => ({}) }));
vi.mock("../platform/page-access", () => ({ createChromePageAccess: () => ({}) }));

const image: DraftFile = {
  id: "i",
  kind: "image",
  name: "chart.png",
  mediaType: "image/png",
  bytes: 2048,
  url: "blob:chart",
};
const csv: DraftFile = {
  id: "t",
  kind: "text",
  name: "data.csv",
  mediaType: "text/plain",
  bytes: 3 * 1024 * 1024,
  kept: 4,
  url: null,
};
/** A model the reader marked as unable to read images and PDFs. */
const blind = modelsRead([
  testProvider({
    models: [testModel("test", { prefs: { ...defaultPrefs(), images: "no", pdf: "no" } })],
  }),
]);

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

/** An event that carries files, as the browser fires it for a drop or a paste. */
function carrying(type: string, field: "dataTransfer" | "clipboardData", files: File[]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, field, { value: { files, types: files.length ? ["Files"] : [] } });
  return event;
}

test("the + menu lists every tab, then files; the arrow keys reach both", async () => {
  const { chat, click, el } = panel({ includePage: false });
  chat.listRefs.mockResolvedValueOnce([other, { ...other, ...page }]);
  click("[data-add]");
  await vi.waitFor(() => expect(el.querySelectorAll("[data-tab]")).toHaveLength(2));
  const rows = [...el.querySelectorAll("[data-tab]")];
  expect(rows.map((row) => row.getAttribute("data-tab"))).toEqual(["3", "4"]);
  expect(rows[0]?.querySelector("img")?.getAttribute("src")).toBe(
    `/_favicon/?pageUrl=${encodeURIComponent(page.url)}&size=32`,
  );
  const picked = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
  const search = el.querySelector("[data-picker] input");
  for (const key of ["ArrowUp", "Enter"]) {
    search?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    flush();
  }
  expect(picked).toHaveBeenCalledOnce();
  expect(chat.toggleRef).not.toHaveBeenCalled();
  expect(el.querySelector("[data-picker]")).toBeNull();
});

test("a mention offers tabs only", async () => {
  const { el, type } = panel();
  type("@");
  await vi.waitFor(() => expect(el.querySelector("[data-tab]")).not.toBeNull());
  expect(el.querySelector("[data-action]")).toBeNull();
});

test("files can be dropped anywhere and pasted; pasted text is left alone", () => {
  const { chat, el, input } = panel();
  const file = new File(["x"], "a.txt");
  const drag = (type: string) => {
    const event = carrying(type, "dataTransfer", [file]);
    document.body.dispatchEvent(event);
    flush();
    return event;
  };
  drag("dragenter");
  expect(el.querySelector("[data-drop]")).not.toBeNull();
  expect(drag("dragover").defaultPrevented).toBe(true);
  expect(drag("drop").defaultPrevented).toBe(true);
  expect(el.querySelector("[data-drop]")).toBeNull();
  expect(chat.addFiles).toHaveBeenLastCalledWith([file]);
  input.dispatchEvent(carrying("paste", "clipboardData", [file]));
  expect(chat.addFiles).toHaveBeenCalledTimes(2);
  const text = carrying("paste", "clipboardData", []);
  input.dispatchEvent(text);
  expect(text.defaultPrevented).toBe(false);
  expect(chat.addFiles).toHaveBeenCalledTimes(2);
});

test("files show what is cut and why others were refused; Backspace removes the last one first", () => {
  const { chat, click, el, input } = panel({
    files: [image, csv],
    refs: [other],
    fileNotes: [{ name: "song.mp3", problem: "type" }],
  });
  expect(el.querySelector("[data-file=text]")?.textContent).toMatch(/3\.0 MB.*files_part 4/);
  expect(el.querySelector("[data-file-note]")?.textContent).toBe("files_type song.mp3");
  expect(el.querySelector("[data-summarize]")).toBeNull();
  expect(input.placeholder).toBe("files_question");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  expect(chat.removeFiles).toHaveBeenCalledExactlyOnceWith(["t"]);
  expect(chat.removeRef).not.toHaveBeenCalled();
  click("[data-remove-file]");
  expect(chat.removeFiles).toHaveBeenLastCalledWith(["i"]);
  click("[data-view]");
  expect(el.querySelector("[data-image-view] img")?.getAttribute("src")).toBe(image.url);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flush();
  expect(el.querySelector("[data-image-view]")).toBeNull();
});

test("suggestions prefer excerpts, then PDFs, images and documents over page actions", () => {
  const { el, set, updateModels } = panel({ files: [csv], refs: [other] });
  const visible = () =>
    [...el.querySelectorAll("[data-suggestion]")].map((item) => item.textContent);
  expect(visible()).toEqual(["suggest_document", "suggest_data", "suggest_checklist"]);
  set((s) => {
    s.files.push(image);
  });
  flush();
  expect(visible()).toEqual(["suggest_describe", "suggest_ocr", "suggest_structure"]);
  set((s) => {
    s.files.push({
      id: "p",
      kind: "pdf",
      name: "notes.pdf",
      mediaType: "application/pdf",
      bytes: 200,
      url: null,
    });
  });
  flush();
  expect(visible()).toEqual(["suggest_document", "suggest_data", "suggest_checklist"]);
  set((s) => {
    s.excerpts.push({ ...page, n: 1, text: "clip", documentId: "doc" });
  });
  flush();
  expect(visible()).toEqual(["suggest_explain", "suggest_translate", "suggest_points"]);
  updateModels(blind);
  expect(visible()).toEqual([]);
  expect(el.querySelector("[data-files-blocked]")).not.toBeNull();
});

test("a model known not to read images holds the message until they or the model are changed", async () => {
  const { chat, click, el, type, input, updateModels } = panel({ files: [image, csv] }, blind);
  type("What is this?");
  const enter = () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  enter();
  expect(chat.ask).not.toHaveBeenCalled();
  expect(el.querySelector("[data-send]:disabled")).not.toBeNull();
  expect(el.querySelector("[data-files-blocked]")?.textContent).toContain("files_no_images test");
  click("[data-drop-blocked]");
  expect(chat.removeFiles).toHaveBeenCalledWith(["i"]);
  updateModels(modelsRead());
  expect(el.querySelector("[data-files-blocked]")).toBeNull();
  enter();
  expect(chat.ask).toHaveBeenCalledOnce();
});

test("nothing is sent while a file is still being added", () => {
  const { chat, el, input, type } = panel({ addingFiles: true });
  type("Go");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(chat.ask).not.toHaveBeenCalled();
  expect(el.querySelector("[data-send]:disabled")).not.toBeNull();
});

function exchange(turn: TurnState, file: DraftFile): ChatMessage[] {
  const { url: _, ...data } = file;
  const common = { mode: "qa", createdAt: 1 } as const;
  return [
    {
      id: "q",
      role: "user",
      metadata: { ...common, windowId: 1 },
      parts: [
        { type: "text", text: "Why?" },
        { type: "data-file", data },
      ],
    },
    {
      id: "a",
      role: "assistant",
      metadata: { ...common, turn, model: "m", calls: [], runId: "r", updatedAt: 1 },
      parts: [],
    },
  ];
}

test("a refused request with an image names a likely cause; one with only text does not", () => {
  const error = { kind: "bad-request", status: 400, retryAfterMs: null, message: "no" } as const;
  const turn: TurnState = { status: "failed", kind: "error", error };
  const first = panel({ messages: exchange(turn, image) });
  expect(first.el.querySelector("[data-media-hint]")?.textContent).toBe("files_maybe_unsupported");
  dispose();
  expect(panel({ messages: exchange(turn, csv) }).el.querySelector("[data-media-hint]")).toBeNull();
});

test("a sent image is read back from storage, and says so when it is no longer there", async () => {
  const messages = exchange({ status: "done" }, image);
  const { el } = panel({ messages });
  await vi.waitFor(() =>
    expect(el.querySelector("[data-sent-file]")?.textContent).toContain("files_gone"),
  );
});

test("a screenshot is offered with the reason when it is not possible, and can be called off", async () => {
  const { chat, click, el, input, set, updateModels } = panel();
  const action = () => el.querySelector<HTMLButtonElement>("[data-action=capture]");
  const change = (fields: object) => {
    set((s) => {
      Object.assign(s, fields);
    });
    flush();
  };
  click("[data-add]");
  await vi.waitFor(() => expect(action()?.disabled).toBe(false));
  change({ access: "unsupported" });
  expect(action()?.textContent).toContain("capture_unsupported");
  updateModels(blind);
  change({ access: "granted" });
  expect(action()?.textContent).toContain("capture_no_images");
  updateModels(modelsRead());
  click("[data-action=capture]");
  expect(chat.capture).toHaveBeenCalledOnce();
  expect(el.querySelector("[data-picker]")).toBeNull();
  change({ capturing: true });
  expect(input.placeholder).toBe("capture_waiting");
  for (const key of ["Enter", "Escape"])
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  expect(chat.captureAll).toHaveBeenCalledOnce();
  expect(chat.cancelCapture).toHaveBeenCalledOnce();
  expect(chat.ask).not.toHaveBeenCalled();
});
