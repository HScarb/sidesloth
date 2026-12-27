import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Chat } from "../../chat/chat";
import { sendMessage } from "../../platform/protocol";
import type { RecordingRow } from "../../recording/archive";
import { evidence } from "../../recording/share";
import type { Row } from "../../recording/timeline";
import HistoryView from "../HistoryView";
import { MessageList } from "../MessageList";
import Results from "./Results";

vi.mock("../../platform/protocol", async (original) => ({
  ...(await original<typeof import("../../platform/protocol")>()),
  sendMessage: vi.fn(async () => ({ ok: true })),
}));

const rows = Array.from({ length: 24 }, (_, i) => ({
  format: 2 as const,
  at: i,
  phase: "operation" as const,
  status: 200,
  method: "POST",
  path: "/api/list",
  segment: 2,
  ...(i === 1 && { step: 4 }),
  body: `{ "page": ${i + 1}, "note": "sample-${i}" }`,
}));
const header: RecordingRow = {
  id: "saved",
  origin: "https://gallery.test",
  fields: ["body"],
  createdAt: 1,
  reason: "stopped",
  count: rows.length,
  conversationId: "original",
};
const result = { ...header, type: "result" as const, savedId: header.id, rows };
let root: HTMLElement;
let dispose: () => void;

beforeEach(() => {
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en-US");
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  root = document.body.appendChild(document.createElement("div"));
});
afterEach(() => {
  dispose();
  root.remove();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

function click(selector: string) {
  const button = root.querySelector<HTMLElement>(selector);
  expect(button, selector).not.toBeNull();
  button?.click();
  flush();
}

function setup(initialStatus = "done") {
  const [status, setStatus] = createSignal(initialStatus);
  const [version, setVersion] = createSignal(0);
  const store = {
    recordings: vi.fn(async (limit: number, offset = 0) =>
      Array.from({ length: Math.min(51 - offset, limit) }, (_, i) => ({
        ...header,
        id: `r${i + offset}`,
      })),
    ),
    recording: vi.fn(async (id: string) => ({ ...header, id, rows })),
    recordingRow: vi.fn(
      async (id: string): Promise<RecordingRow | undefined> => ({ ...header, id }),
    ),
    recordingConversations: vi.fn(async () => ["later"]),
    conversationRecordings: vi.fn(async () => ["saved"]),
  };
  const chat = {
    state: {
      get recordingsVersion() {
        return version();
      },
      history: ["original", "later"].map((id) => ({ id, title: id, updatedAt: 1, status: "" })),
      messages: [
        {
          id: "u",
          role: "user",
          metadata: { mode: "qa" },
          parts: [
            { type: "data-recording", data: { id: "user" } },
            { type: "text", text: "compare" },
          ],
        },
        {
          id: "a",
          role: "assistant",
          metadata: {
            mode: "agent",
            model: "example",
            turn: {
              get status() {
                return status();
              },
            },
            recordingId: "agent",
          },
          parts: [],
        },
      ],
    },
    openHistory: vi.fn(),
    closeHistory: vi.fn(),
    recordingStore: store,
    recordingRecipient: () => null,
  } as unknown as Chat;
  const select = vi.fn();
  const mount = (recordingId?: string) => {
    dispose = render(
      () => (
        <HistoryView chat={chat} onClose={vi.fn()} onSelect={select} recordingId={recordingId} />
      ),
      root,
    );
    flush();
  };
  return { store, chat, mount, setVersion, setStatus, select };
}

const visible = (selector: string) =>
  vi.waitFor(() => expect(root.querySelector(selector), selector).not.toBeNull());

test("history starts with chats; the recording tab pages only headers and opens one timeline on demand", async () => {
  const { store, mount, select } = setup();
  mount();
  expect(root.querySelectorAll("[data-conversation]")).toHaveLength(2);
  expect(store.recordings).not.toHaveBeenCalled();
  click("[data-history-recordings]");
  await visible("[data-open-recording]");
  expect(root.querySelectorAll("[data-open-recording]")).toHaveLength(50);
  expect(root.querySelector("[data-open-recording]")?.textContent).toContain(
    `record_start_origin: ${header.origin}`,
  );
  click("[data-recordings-older]");
  await visible('[data-open-recording="r50"]');
  expect(root.querySelectorAll("[data-open-recording]")).toHaveLength(1);
  expect(store.recording).not.toHaveBeenCalled();
  click('[data-open-recording="r50"]');
  await visible("[data-record-result]");
  expect(store.recording).toHaveBeenCalledExactlyOnceWith("r50");
  expect(root.querySelector("[data-recording-source]")?.textContent).toContain("original");
  click('[data-recording-reference="later"]');
  expect(select).toHaveBeenCalledWith("later");
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  click("[data-record-export]");
  expect(create).not.toHaveBeenCalled();
  click("[data-confirm-export]");
  const { origin, fields, reason } = header;
  const download = create.mock.calls[0]?.[0] as Blob;
  expect(JSON.parse(await download.text())).toEqual({
    origin,
    fields,
    reason,
    rows,
  });
});

test("filter by chat, cancel or confirm deleting just the recording", async () => {
  const { store, mount } = setup();
  mount();
  click('[data-conversation="original"] [data-related-recordings]');
  await visible('[data-open-recording="saved"]');
  expect(store.conversationRecordings).toHaveBeenCalledWith("original");
  expect(store.recordings).not.toHaveBeenCalled();
  click('[data-open-recording="saved"]');
  await visible("[data-delete-recording]");
  click("[data-delete-recording]");
  expect(root.textContent).toContain("history_recording_confirm");
  click("[data-cancel-recording-delete]");
  expect(sendMessage).not.toHaveBeenCalled();
  click("[data-delete-recording]");
  click("[data-confirm-recording-delete]");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith("chat", {
    type: "delete-recording",
    id: "saved",
  });
  await vi.waitFor(() => expect(root.querySelector("[data-record-result]")).toBeNull());
});

function messages(chat: Chat) {
  const open = vi.fn();
  dispose = render(
    () => (
      <MessageList
        chat={chat}
        onCite={vi.fn()}
        onNew={vi.fn()}
        onView={vi.fn()}
        onChangeModel={vi.fn()}
        onRecording={open}
      />
    ),
    root,
  );
  flush();
  return open;
}

test("a running or waiting Agent recording is not mistaken for a deleted one", async () => {
  const { chat, store, setStatus } = setup("running");
  store.recordingRow.mockImplementation(async (id) => (id === "agent" ? undefined : header));
  messages(chat);
  await visible('[data-sent-recording="user"]');
  expect(root.textContent).not.toContain("history_recording_deleted");
  setStatus("waiting");
  flush();
  expect(store.recordingRow).not.toHaveBeenCalledWith("agent");
  setStatus("done");
  flush();
  await vi.waitFor(() => expect(root.textContent).toContain("history_recording_deleted"));
});

test("a deleted recording replaces both message links without reading the timeline", async () => {
  const { chat, store, setVersion } = setup();
  const open = messages(chat);
  await visible('[data-sent-recording="agent"]');
  click('[data-sent-recording="user"]');
  click('[data-sent-recording="agent"]');
  expect(open.mock.calls).toEqual([["user"], ["agent"]]);
  store.recordingRow.mockResolvedValue(undefined);
  setVersion(1);
  flush();
  await vi.waitFor(() =>
    expect(root.textContent?.match(/history_recording_deleted/g)).toHaveLength(2),
  );
  expect(root.textContent).toContain("compare");
  expect(store.recording).not.toHaveBeenCalled();
});

test("following a message opens only its detail; clearing drops the timeline without fetching it again", async () => {
  const { store, mount, setVersion } = setup();
  mount("saved");
  await visible("[data-record-result]");
  expect(store.recordings).not.toHaveBeenCalled();
  store.recordingRow.mockResolvedValue(undefined);
  setVersion(1);
  flush();
  await vi.waitFor(() => expect(root.textContent).toContain("history_recording_deleted"));
  expect(root.querySelector("[data-record-export]")).toBeNull();
  expect(store.recording).toHaveBeenCalledOnce();
});

test("returning to chats with the keyboard ignores a late recording index", async () => {
  const { store, mount } = setup();
  const pending = Promise.withResolvers<RecordingRow[]>();
  store.recordings.mockReturnValueOnce(pending.promise);
  mount();
  const key = (key: string) => {
    root
      .querySelector('[role=tab][aria-selected="true"]')
      ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    flush();
  };
  key("ArrowRight");
  expect(document.activeElement).toBe(root.querySelector("[data-history-recordings]"));
  expect(store.recordings).toHaveBeenCalledOnce();
  key("ArrowLeft");
  pending.resolve([header]);
  await pending.promise;
  flush();
  expect(root.querySelectorAll("[data-conversation]")).toHaveLength(2);
  expect(root.querySelector("[data-open-recording]")).toBeNull();
});

test("clearing the archive while a manual preview is open removes export and selection", async () => {
  const { chat, store, setVersion } = setup();
  dispose = render(() => <Results result={result} chat={chat} />, root);
  flush();
  expect(root.querySelector("[data-record-export]")).not.toBeNull();
  store.recordingRow.mockResolvedValue(undefined);
  setVersion(1);
  flush();
  await vi.waitFor(() => expect(root.textContent).toContain("history_recording_deleted"));
  expect(root.querySelector("[data-record-export]")).toBeNull();
});

function preview(requests: Row[] = rows) {
  const [recipient, setRecipient] = createSignal({ recipient: "private-url", label: "Provider A" });
  const shareRecording = vi.fn(() => true);
  const chat = { state: {}, recordingRecipient: recipient, shareRecording } as unknown as Chat;
  const done = vi.fn();
  dispose = render(
    () => <Results result={{ ...result, rows: requests }} chat={chat} onShared={done} />,
    root,
  );
  flush();
  return { shareRecording, setRecipient, done };
}

test("one timeline opens details on demand and keeps original request numbers across filters and pages", () => {
  const { shareRecording } = preview(
    rows.map((row, i) => ({
      ...row,
      path: i % 2 ? "/api/checks" : row.path,
      metrics: { durationMs: 12 },
    })),
  );
  expect(root.querySelectorAll("[data-endpoint]")).toHaveLength(0);
  expect(root.querySelector("[data-request-detail]")).toBeNull();
  expect(root.querySelectorAll("[data-request]")).toHaveLength(20);
  expect(root.querySelector("[data-waterfall]")).not.toBeNull();
  click("[data-select-page]");
  expect(root.querySelectorAll("[data-share-request]:checked")).toHaveLength(20);
  const jump = root.querySelector<HTMLInputElement>("[data-jump]");
  if (!jump) throw Error("Missing page input");
  jump.focus();
  jump.value = "2";
  jump.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  flush();
  click('[data-request="21"]');
  expect(root.querySelector("[data-request-detail]")?.textContent).toContain("checks");
  click("[data-detail-close]");
  expect(root.querySelector("[data-request-detail]")).toBeNull();
  click('[data-share-request="21"]');
  expect(root.querySelector<HTMLInputElement>("[data-select-page]")?.indeterminate).toBe(true);
  const search = root.querySelector<HTMLInputElement>("[data-record-search]");
  if (!search) throw Error("Missing search input");
  search.value = "CHECKS";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
  expect(root.querySelector('[data-request="0"]')).toBeNull();
  expect(root.querySelectorAll("[data-share-request]:checked")).toHaveLength(11);
  click("[data-record-clear]");
  click("[data-select-all]");
  click("[data-share-recording]");
  expect(shareRecording).toHaveBeenCalledWith(
    {
      id: "saved",
      recipient: "private-url",
      indices: rows.flatMap((_, i) => (i % 2 ? [i] : [])),
    },
    expect.any(String),
  );
});

test("changing page size keeps the inspected row; implicit matches require review even for one request", () => {
  const { shareRecording } = preview(
    rows.map((row, i) => ({ ...row, status: i === 20 ? 403 : 200 })),
  );
  expect(root.querySelector("[data-waterfall]")).toBeNull();
  click("[data-record-next]");
  click('[data-request="20"]');
  const pick = (selector: string, value: string) => {
    const select = root.querySelector<HTMLSelectElement>(selector);
    if (!select) throw Error(selector);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
  };
  pick(".rec-pager select", "12");
  expect(root.querySelectorAll("[data-request]")).toHaveLength(12);
  expect(root.querySelector('[data-request="20"][aria-current=true]')).not.toBeNull();
  pick("[data-record-status]", "4");
  expect(root.querySelectorAll("[data-request]")).toHaveLength(1);
  expect(root.querySelector("[data-request-detail]")).toBeNull();
  click("[data-share-recording]");
  expect(shareRecording).not.toHaveBeenCalled();
  expect(root.querySelector("[data-share-preview]")?.textContent).toMatch(/^R21 /);
});

test("old history retains only stored fields and never infers a change on a masked path", () => {
  const old: Row = {
    at: 0,
    phase: "operation",
    status: 200,
    method: "POST",
    path: "/:redacted",
    body: { page: 1 },
  };
  preview([old, { ...old, body: { page: 2 } }]);
  click('[data-request="1"]');
  expect(root.querySelector("[data-request-detail]")?.textContent).toContain(":redacted");
  expect(root.querySelector("[data-changes]")?.textContent).toContain("record_no_changes");
  click("[data-record-tab=payload]");
  expect(root.querySelector("[data-request-detail]")?.textContent).toMatch(/page.*2/s);
});

test("requests, checkboxes, details and the selected preview identify each actual site", () => {
  const other = "https://second.gallery.test:8443";
  const visits = rows.slice(0, 3).map((row, i) => (i === 1 ? { ...row, origin: other } : row));
  preview(visits);
  expect(root.textContent).toContain("record_coverage");
  expect(root.querySelectorAll("[data-request]")).toHaveLength(3);
  for (const [i, origin] of [header.origin, other].entries()) {
    expect(root.querySelector(`[data-request="${i}"]`)?.textContent).toContain(origin);
    expect(root.querySelector(`[data-share-request="${i}"]`)?.getAttribute("aria-label")).toContain(
      origin,
    );
    click(`[data-request="${i}"]`);
    expect(root.querySelector("[data-request-detail]")?.textContent).toContain(origin);
    click(`[data-share-request="${i}"]`);
  }
  click("[data-record-preview]");
  const text = root.querySelector("[data-share-preview]")?.textContent;
  expect(text).toBe(evidence(visits, [0, 1], header.origin));
  expect(text).toContain(header.origin);
  expect(text).toContain(other);
  expect(text).toContain("sample-1");
  expect(text).not.toContain("sample-2");
});

test("when only the second site made requests, export and details distinguish it from the start", async () => {
  const origin = "https://other.test";
  const requests = rows.slice(0, 1).map((row) => ({ ...row, origin }));
  preview(requests);
  expect(root.textContent).toContain(`record_start_origin: ${header.origin}`);
  click('[data-request="0"]');
  for (const selector of ["[data-request]", "[data-request-detail]"])
    expect(root.querySelector(selector)?.textContent).toContain(origin);
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  click("[data-record-export]");
  expect(create).not.toHaveBeenCalled();
  click("[data-confirm-export]");
  const download = create.mock.calls[0]?.[0] as Blob;
  expect(JSON.parse(await download.text())).toMatchObject({
    origin: header.origin,
    rows: requests,
  });
});

test("preview only selected requests for this provider, and reset the selection on a model change", () => {
  const { shareRecording, setRecipient, done } = preview();
  expect(root.textContent).toContain("record_saved");
  expect(root.querySelector('[data-request="1"]')?.textContent).toMatch(/segment 2.*step 4/);
  expect(root.querySelector('[data-request="0"]')?.textContent).toContain(
    "history_recording_unlinked",
  );
  click('[data-share-request="1"]');
  click("[data-record-preview]");
  expect(root.textContent).toContain("Provider A");
  expect(root.innerHTML).not.toContain("private-url");
  expect(root.querySelector("[data-share-preview]")?.textContent).toBe(
    evidence(rows, [1], header.origin),
  );
  expect(shareRecording).not.toHaveBeenCalled();
  setRecipient({ recipient: "another-model", label: "Provider B" });
  flush();
  expect(root.querySelector("[data-share-preview]")).toBeNull();
  expect(root.querySelector("[data-share-request]:checked")).toBeNull();
  click('[data-share-request="0"]');
  click("[data-share-recording]");
  expect(shareRecording).toHaveBeenCalledExactlyOnceWith(
    {
      id: "saved",
      indices: [0],
      recipient: "another-model",
    },
    evidence(rows, [0], header.origin),
  );
  expect(done).toHaveBeenCalledOnce();
});

test("a detached manual result can be exported but cannot attach to a different draft", () => {
  const { chat } = setup();
  chat.recordingRecipient = () => ({ recipient: "private-url", label: "Provider A" });
  dispose = render(() => <Results result={{ ...result, detached: true }} chat={chat} />, root);
  flush();
  expect(root.querySelector("[data-record-export]")).not.toBeNull();
  expect(root.querySelector("[data-share-request]")).toBeNull();
});

test("selecting all pages keeps every request until a complete batch is chosen", () => {
  const requests = rows.map((row) => ({ ...row, body: "a".repeat(410) }));
  const { shareRecording } = preview(requests);
  click("[data-select-all]");
  click("[data-record-next]");
  expect(root.querySelectorAll("[data-share-request]:checked")).toHaveLength(4);
  click("[data-share-recording]");
  expect(shareRecording).not.toHaveBeenCalled();
  click("[data-batch-next]");
  const text = root.querySelector("[data-share-preview]")?.textContent ?? "";
  expect(text.length).toBeLessThanOrEqual(8192);
  const indices = text.split("\n").map((line) => Number(line.slice(1, line.indexOf(" "))) - 1);
  expect(indices[0]).toBeGreaterThan(0);
  expect(text).toBe(evidence(requests, indices, header.origin));
  click("[data-share-batch]");
  expect(shareRecording).toHaveBeenCalledExactlyOnceWith(
    {
      id: "saved",
      recipient: "private-url",
      indices,
    },
    text,
  );
});

test("an open request can be cited directly without selecting its neighbours", () => {
  const { shareRecording } = preview();
  click('[data-request="0"]');
  click("[data-share-recording]");
  expect(shareRecording).toHaveBeenCalledExactlyOnceWith(
    {
      id: "saved",
      recipient: "private-url",
      indices: [0],
    },
    evidence(rows, [0], header.origin),
  );
});
