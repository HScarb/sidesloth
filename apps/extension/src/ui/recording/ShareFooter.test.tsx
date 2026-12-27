import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Chat } from "../../chat/chat";
import type { RecordingDraft } from "../../chat/types";
import { evidence } from "../../recording/share";
import type { Result } from "./client";
import { ShareFooter } from "./ShareFooter";

const origin = "https://gallery.test";
let root: HTMLElement;
let dispose: () => void;

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key, values) => `${key} ${values}`);
});

afterEach(() => {
  dispose();
  root.remove();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

function mount(recording?: RecordingDraft) {
  const readBody = vi.fn((i: number) => (i === 1 ? "<".repeat(2000) : `body-${i}`));
  const result: Result = {
    type: "result",
    savedId: "saved",
    origin,
    reason: "stopped",
    fields: ["body"],
    rows: Array.from({ length: 43 }, (_, i) => ({
      format: 2,
      phase: "operation",
      method: "POST",
      path: "/api/list",
      status: 200,
      at: i,
      get body() {
        return readBody(i);
      },
    })),
  };
  const shareRecording = vi.fn(() => true);
  const chat = { state: { recording }, shareRecording } as unknown as Chat;
  const [selected, setSelected] = createSignal<number[]>([]);
  const [current, setCurrent] = createSignal<number | undefined>(0);
  const [recipient, setRecipient] = createSignal("private-endpoint");
  const matches = Array.from({ length: 21 }, (_, i) => i * 2 + 2);
  const done = vi.fn();
  dispose = render(
    () => (
      <ShareFooter
        result={result}
        chat={chat}
        recipient={recipient()}
        label="Provider / Model"
        selected={selected()}
        matches={matches}
        current={current()}
        onSelect={setSelected}
        onShared={done}
      />
    ),
    root,
  );
  flush();
  return { result, readBody, matches, setCurrent, setSelected, setRecipient, shareRecording, done };
}

function click(selector: string) {
  const button = root.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  button?.click();
  flush();
}

test("checking and clearing cost no payload reads; changes invalidate the preview even with the same provider label", () => {
  const { readBody, setSelected, setRecipient, shareRecording } = mount();
  click("[data-select-all]");
  expect(root.querySelector("[data-share-recording]")?.textContent).toContain(
    "record_cite_batches",
  );
  click("[data-record-clear]");
  expect(root.querySelector("[data-share-recording]")?.textContent).toContain(
    "record_cite_current",
  );
  setSelected([3]);
  flush();
  expect(readBody).not.toHaveBeenCalled();
  click("[data-record-preview]");
  expect(root.querySelector("[data-share-preview]")?.textContent).toContain("body-3");
  expect(root.innerHTML).not.toContain("private-endpoint");
  setSelected([4]);
  flush();
  expect(root.querySelector("dialog")).toBeNull();
  click("[data-record-preview]");
  setRecipient("another-endpoint");
  flush();
  expect(root.querySelector("dialog")).toBeNull();
  expect(shareRecording).not.toHaveBeenCalled();
});

test("without a selection or current request, review only one page of matching evidence and attach only the chosen batch", () => {
  const { setCurrent, shareRecording, matches, done, result } = mount();
  setCurrent(undefined);
  flush();
  expect(root.querySelector("[data-share-recording]")?.textContent?.trim()).toBe("record_cite");
  click("[data-share-recording]");
  const text = () => root.querySelector("[data-share-preview]")?.textContent;
  expect(text()).toBe(evidence(result.rows, matches.slice(0, 20), origin));
  click("[data-batch-next]");
  expect(text()).toBe(evidence(result.rows, [42], origin));
  expect(shareRecording).not.toHaveBeenCalled();
  click("[data-share-batch]");
  expect(shareRecording).toHaveBeenCalledExactlyOnceWith(
    {
      id: "saved",
      indices: [42],
      recipient: "private-endpoint",
    },
    expect.any(String),
  );
  expect(done).toHaveBeenCalledOnce();
});

test("single and mixed oversize selections identify the row and never silently share a subset", () => {
  const { setSelected, shareRecording } = mount();
  setSelected([1]);
  flush();
  click("[data-share-recording]");
  expect(root.textContent).toContain("record_row_oversize R2");
  expect(root.querySelector("[data-share-batch]")).toBeNull();
  click("[data-preview-close]");
  setSelected([1, 3]);
  flush();
  click("[data-share-recording]");
  expect(root.textContent).toContain("record_row_oversize R2");
  expect(shareRecording).not.toHaveBeenCalled();
  click("[data-share-batch]");
  expect(shareRecording).toHaveBeenCalledWith(
    expect.objectContaining({ indices: [3] }),
    expect.any(String),
  );
});

test.each<RecordingDraft>([
  { id: "saved", indices: [3] },
  { id: "other" },
  { origin, fields: [], reload: true, tabId: 1 },
])("replacing %o requires explicit confirmation and cancelling changes nothing", (draft) => {
  const { shareRecording, done } = mount(draft);
  click("[data-share-recording]");
  click("[data-preview-close]");
  expect(shareRecording).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
  click("[data-share-recording]");
  click("[data-confirm-replace]");
  expect(shareRecording).toHaveBeenCalledExactlyOnceWith(
    {
      id: "saved",
      indices: [0],
      recipient: "private-endpoint",
    },
    expect.any(String),
  );
  expect(done).toHaveBeenCalledOnce();
});

test("the same selection needs no confirmation and a rejected draft leaves the panel open", () => {
  const { shareRecording, done } = mount({ id: "saved", indices: [0] });
  shareRecording.mockReturnValue(false);
  click("[data-share-recording]");
  expect(shareRecording).toHaveBeenCalledOnce();
  expect(root.textContent).toContain("history_recording_rejected");
  expect(done).not.toHaveBeenCalled();
});
