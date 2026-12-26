import type { ChatDataParts, ChatMessage, PageAction } from "@sidesloth/core";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { page, panel } from "../../testing/panel";

vi.mock("../../chat/chat", () => ({ createChat: vi.fn() }));
vi.mock("../../platform/chat-store", () => ({ createChatStore: vi.fn() }));
vi.mock("../../platform/page-access", () => ({ createChromePageAccess: vi.fn() }));
vi.mock("../i18n", () => ({
  language: () => "en",
  msg: (key: string, ...values: string[]) => [key, ...values].join(" "),
}));

let dispose = () => {};
afterEach(() => dispose());

const submit: PageAction = {
  do: "click",
  kind: "submit",
  mine: null,
  role: "button",
  name: "提交",
  row: "SO-10012 客户12",
  to: "https://hr.test/save?x=1",
  fields: [
    ["手机", "139"],
    ["备注", ""],
  ],
  text: "",
};
type Asked = ChatDataParts["approval"] extends infer A
  ? A extends unknown
    ? Omit<A, "tabId" | "url" | "title" | "toolCallId">
    : never
  : never;
function ask(asked: Asked, tabId = page.tabId) {
  const message = {
    id: "reply",
    role: "assistant",
    metadata: {
      mode: "agent",
      createdAt: 0,
      updatedAt: 0,
      model: "m",
      runId: "r",
      calls: [],
      turn: { status: "waiting" },
    },
    parts: [
      {
        type: asked.reason === "recording" ? "tool-request_recording" : "tool-act",
        toolCallId: "t",
        state: "approval-requested",
        input: {},
        approval: { id: "ask" },
      },
      {
        type: "data-approval",
        data: { ...asked, tabId, url: "https://hr.test/new", title: "HR", toolCallId: "t" },
      },
    ],
  } as ChatMessage;
  const shown = panel({ messages: [message], mode: "agent" });
  dispose = shown.dispose;
  return shown;
}

test("a recording request can be refused without opening the recording offer", () => {
  const { el, click, chat } = ask({ reason: "recording", upgrade: false });
  expect(el.querySelector("fieldset")?.textContent).toContain("hr.test");
  click("[data-skip=recording]");
  expect(chat.decide).toHaveBeenCalledExactlyOnceWith("reply", "ask", false);
});

test("a submission shows what the page would send, and each of the three answers is its own", () => {
  const { el, click, chat } = ask({ reason: "write", action: submit });
  const text = el.querySelector("fieldset")?.textContent ?? "";
  for (const fact of ["hr.test/save", "提交", "SO-10012 客户12", "手机", "139", "confirm_empty"])
    expect(text).toContain(fact);
  click("[data-allow=write]");
  expect(chat.decide).toHaveBeenLastCalledWith("reply", "ask", true);
});

test("doing it by hand waits for the reader, and is not a refusal", async () => {
  const { el, click, chat } = ask({ reason: "write", action: submit }, 9);
  click("[data-self=write]");
  await vi.waitFor(() => {
    flush();
    expect(el.querySelector("[data-continue=write]")).not.toBeNull();
  });
  expect(chat.activateRef).toHaveBeenCalledWith(9);
  expect(chat.decide).not.toHaveBeenCalled();
  expect(el.querySelector("[data-allow=write]")).toBeNull();
  await vi.waitFor(() => {
    flush();
    expect(el.querySelector<HTMLButtonElement>("[data-continue=write]")?.disabled).toBe(false);
  });
  click("[data-continue=write]");
  expect(chat.decide).toHaveBeenLastCalledWith("reply", "ask", false, true);
});

test("a payment can only be done by hand or refused", () => {
  const { el, click, chat } = ask({
    reason: "write",
    action: { ...submit, kind: null, mine: "pay" },
  });
  expect(el.textContent).toContain("mine_pay");
  expect(el.querySelector("[data-allow]")).toBeNull();
  click("[data-skip=write]");
  expect(chat.decide).toHaveBeenLastCalledWith("reply", "ask", false);
});

test("an address is shown whole, and the sites are named", () => {
  const to = `https://x.test/?q=${"a".repeat(300)}`;
  const first = ask({ reason: "url", to });
  expect(first.el.querySelector("[data-address]")?.textContent).toBe(to);
  first.dispose();
  const { el } = ask({ reason: "site", sites: ["https://crm.test", "https://a.test:8080"] });
  expect([...el.querySelectorAll("[data-site]")].map((e) => e.textContent)).toEqual([
    "crm.test",
    "a.test:8080",
  ]);
});
