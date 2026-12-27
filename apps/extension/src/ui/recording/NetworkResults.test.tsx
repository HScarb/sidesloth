import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import type { Chat } from "../../chat/chat";
import type { NetworkRow, Snapshot } from "../../network/snapshot";
import { networkEvidence } from "../../recording/share";
import { NetworkResults } from "./Results";

const origin = "https://isle.example";
const other = "https://cdn.example";
let root: HTMLElement;
let dispose: () => void;

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key, values) => `${key} ${values}`);
});
afterEach(() => {
  dispose?.();
  root.remove();
  vi.restoreAllMocks();
  fakeBrowser.reset();
});

function mount(count = 15, model = true, draft = false) {
  const rows = Array.from(
    { length: count },
    (_, i): NetworkRow => ({
      format: 2,
      origin: i === 1 ? other : origin,
      method: "GET",
      path: "/api/gallery",
      status: 200,
      query: `?page=${i + 1}&token=[redacted]`,
      ...(i === 0 ? {} : { at: i * 100, metrics: { durationMs: 50 } }),
      requestHeaders: [["Accept", "text/plain"]],
      ...(i === 1
        ? { body: JSON.stringify({ name: "a".repeat(8192) }) }
        : i === 0
          ? { body: { unavailable: "file" } }
          : {}),
    }),
  );
  const [snapshot, setSnapshot] = createSignal<Snapshot>({ rows, limited: true, omitted: true });
  const [recipient, setRecipient] = createSignal(model ? "endpoint" : "");
  const [refreshing, setRefreshing] = createSignal(false);
  const chat = {
    state: { recording: draft ? { id: "saved" } : undefined },
    recordingRecipient: () =>
      recipient() ? { recipient: recipient(), label: "Provider / Model" } : null,
  } as unknown as Chat;
  const add = vi.fn(async () => true);
  const refresh = vi.fn();
  dispose = render(
    () => (
      <NetworkResults
        snapshot={snapshot()}
        origin={origin}
        readAt={Date.now()}
        chat={chat}
        refreshing={refreshing()}
        onRefresh={refresh}
        onAdd={add}
      />
    ),
    root,
  );
  flush();
  return { rows, add, refresh, setRecipient, setRefreshing, setSnapshot };
}

const find = (selector: string) => root.querySelector<HTMLElement>(selector);
function click(selector: string) {
  const el = find(selector);
  expect(el, selector).not.toBeNull();
  el?.click();
  flush();
}
function search(value: string) {
  const input = root.querySelector<HTMLInputElement>("[data-record-search]");
  if (!input) throw Error("Missing search");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
}
const preview = () => find("[data-share-preview]")?.textContent;

test("without a model, inspect and copy filtered data, not a simulated recording", () => {
  const { refresh } = mount(15, false);
  expect(find("[data-share-recording], [type=checkbox], [data-record-export]")).toBeNull();
  expect(root.textContent).toContain("network_inspector_limited 15");
  expect(root.textContent).toContain("network_inspector_omitted");
  expect(find('[data-request="0"] [data-waterfall] i')).toBeNull();
  expect(find('[data-request="1"] [data-waterfall] i')).not.toBeNull();
  click('[data-request="0"]');
  expect(find("[data-request-detail]")?.textContent).toContain("record_unknown");
  expect(find("[data-request-detail]")?.textContent).not.toContain("record_operation");
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  click("[data-detail-copy]");
  expect(copy.mock.calls[0]?.[0]).toContain("?page=1&token=[redacted]");
  expect(copy.mock.calls[0]?.[0]).not.toMatch(/phase|operation|"at"/);
  search("?page=3&");
  click('[data-request="2"]');
  expect(find("[data-changes]")?.textContent).toContain('page: "1" → "3"');
  click("[data-network-refresh]");
  expect(refresh).toHaveBeenCalledWith(false);
});

test("12 visible, implicit review of all 15, explicit selection beats a different open detail", () => {
  const { add, rows } = mount();
  expect(root.querySelectorAll("[data-request]")).toHaveLength(12);
  expect(find(".rec-pager")?.textContent).toContain("1–12 / 15");
  click("[data-share-recording]");
  expect(preview()).toBe(
    networkEvidence(
      rows,
      rows.map((_, i) => i),
      [],
    ),
  );
  expect(add).not.toHaveBeenCalled();
  click("[data-preview-close]");
  click('[data-request="0"]');
  expect(find("[data-share-request]:checked")).toBeNull();
  click('[data-share-request="1"]');
  click("[data-share-recording]");
  expect(add).toHaveBeenCalledExactlyOnceWith([1], [], "endpoint", networkEvidence(rows, [1], []));
});

test("show hidden selections and confirm only the previewed fields and rows", () => {
  const { add, rows } = mount();
  click('[data-share-request="1"]');
  click("[data-record-next]");
  click('[data-share-request="12"]');
  search("?page=13");
  click("[data-share-recording]");
  expect(add).not.toHaveBeenCalled();
  expect(find("dialog")?.textContent).toContain("network_inspector_hidden 1");
  click('[data-network-field="query"]');
  click('[data-network-field="metrics"]');
  const text = networkEvidence(rows, [1, 12], ["query", "metrics"]);
  expect(preview()).toBe(text);
  click("[data-preview-add]");
  expect(add).toHaveBeenCalledExactlyOnceWith([1, 12], ["query", "metrics"], "endpoint", text);
});

test("field changes restart batching, oversize is explicit and cancelling forgets extra fields", () => {
  const { add, rows } = mount(25);
  click("[data-select-all]");
  click("[data-share-recording]");
  click("[data-batch-next]");
  expect(preview()).toBe(networkEvidence(rows, [20, 21, 22, 23, 24], []));
  click('[data-network-field="body"]');
  expect(find("dialog")?.textContent).toContain("record_row_oversize R2");
  expect(preview()).toMatch(/^R1 /);
  click("[data-preview-close]");
  click("[data-share-recording]");
  click("[data-batch-next]");
  click("[data-share-batch]");
  const batch = [20, 21, 22, 23, 24];
  expect(add).toHaveBeenCalledExactlyOnceWith(
    batch,
    [],
    "endpoint",
    networkEvidence(rows, batch, []),
  );
});

test("confirm replacing any draft; changing recipient or snapshot invalidates the selection", () => {
  const { add, setRecipient, setSnapshot, rows, refresh, setRefreshing } = mount(15, true, true);
  click('[data-request="0"]');
  click("[data-share-recording]");
  expect(find("[data-confirm-replace]")).not.toBeNull();
  click("[data-preview-close]");
  expect(add).not.toHaveBeenCalled();
  click("[data-select-page]");
  click("[data-network-refresh]");
  expect(refresh).toHaveBeenCalledWith(true);
  setRefreshing(true);
  flush();
  expect(find("[data-network-refresh]")?.hasAttribute("disabled")).toBe(true);
  expect(find("[data-share-recording]")?.hasAttribute("disabled")).toBe(true);
  setRefreshing(false);
  flush();
  click("[data-record-preview]");
  expect(preview()).toContain("R12 ");
  setRecipient("different-endpoint");
  flush();
  expect(find("dialog, [data-share-request]:checked")).toBeNull();
  click("[data-record-next]");
  click("[data-select-page]");
  click("[data-record-preview]");
  setSnapshot({ rows: [...rows], limited: false, omitted: false });
  flush();
  expect(find("dialog, [data-share-request]:checked, [data-request-detail]")).toBeNull();
  expect(find('[data-request="0"]')).not.toBeNull();
});

test("a failed replacement keeps the selection, a stale failure does not affect the next review", async () => {
  const { add, setRecipient, rows } = mount(15, true, true);
  click('[data-share-request="0"]');
  click("[data-share-recording]");
  expect(find('[data-network-field="body"]')?.hasAttribute("disabled")).toBe(true);
  expect(find('[data-network-field="responseHeaders"]')?.hasAttribute("disabled")).toBe(true);
  click('[data-network-field="requestHeaders"]');
  add.mockResolvedValueOnce(false);
  click("[data-confirm-replace]");
  expect(add).toHaveBeenCalledExactlyOnceWith(
    [0],
    ["requestHeaders"],
    "endpoint",
    networkEvidence(rows, [0], ["requestHeaders"]),
  );
  await vi.waitFor(() => expect(root.textContent).toContain("history_recording_rejected"));
  expect(find('[data-share-request="0"]:checked')).not.toBeNull();
  const pending = Promise.withResolvers<boolean>();
  add.mockReturnValueOnce(pending.promise);
  click("[data-share-recording]");
  click("[data-confirm-replace]");
  expect(find("[data-confirm-replace]")?.hasAttribute("disabled")).toBe(true);
  setRecipient("new-endpoint");
  flush();
  click('[data-share-request="2"]');
  click("[data-record-preview]");
  pending.resolve(false);
  await pending.promise;
  await Promise.resolve();
  flush();
  expect(root.textContent).not.toContain("history_recording_rejected");
  expect(preview()).toBe(networkEvidence(rows, [2], []));
});

test("closing review restores direct current-row citation without extra fields", () => {
  const { add, rows } = mount();
  click('[data-request="0"]');
  click("[data-record-preview]");
  click('[data-network-field="query"]');
  click("[data-preview-close]");
  click("[data-share-recording]");
  expect(add).toHaveBeenCalledExactlyOnceWith([0], [], "endpoint", networkEvidence(rows, [0], []));
});
