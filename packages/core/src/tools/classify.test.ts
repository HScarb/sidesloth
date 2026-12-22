import type { Facts, FormFacts, PageStep } from "@sidesloth/actions";
import { describe, expect, test } from "vitest";
import { classify } from "./classify";

const form = (over: Partial<FormFacts> = {}): FormFacts => ({
  method: "get",
  action: "https://hr.test/save",
  search: false,
  enter: true,
  button: "Save",
  fields: [],
  ...over,
});
const facts = (name: string, over: Partial<Facts> = {}): Facts => ({
  role: "button",
  name,
  tag: "button",
  secret: false,
  file: false,
  disabled: false,
  text: null,
  link: null,
  newTab: false,
  submitter: false,
  expands: false,
  picking: false,
  form: null,
  row: "",
  money: "",
  card: false,
  ...over,
});
const link = (name: string, to = "https://hr.test/x") =>
  facts(name, { role: "link", tag: "a", link: to });
const field = (over: Partial<Facts> = {}) =>
  facts("Name", { role: "textbox", tag: "input", text: "line", ...over });
const judge = (f: Facts, step: Partial<PageStep> = {}, url = "https://hr.test/") => {
  const verdict = classify({ do: "click", ...step }, f, url);
  return verdict.do === "ask"
    ? `ask ${verdict.kind}`
    : verdict.do === "user"
      ? `user ${verdict.why}`
      : "do";
};

describe("only what is structurally safe is done without asking", () => {
  test.each([
    ["a tab", facts("付款记录", { role: "tab" })],
    ["an option", facts("信用卡支付", { role: "option" })],
    ["something that opens", facts("Actions", { expands: true })],
    ["a calendar day", facts("24", { role: "gridcell" })],
    ["a plain link", link("Report")],
    ["a link about payment", link("支付方式说明")],
    ["a link about access", link("授权管理")],
    ["a search", facts("Search", { submitter: true, form: form({ search: true }) })],
    ["a safe word", facts("编辑")],
    ["a safe word in English", facts(" Next ")],
    ["a text field", field()],
    ["a box in a form", facts("Agree", { role: "checkbox", form: form() })],
  ])("%s", (_, f) => expect(judge(f)).toBe("do"));

  test.each([
    ["no name", facts("")],
    ["a word nobody listed", facts("预约")],
    ["another", facts("Transfer")],
    ["a safe word in a longer name", facts("取消订单")],
    ["a menu item", facts("Rename", { role: "menuitem" })],
    ["a switch outside a form", facts("Notifications", { role: "switch" })],
    ["a box outside a form", facts("Done", { role: "checkbox" })],
  ])("%s is asked about", (_, f) => expect(judge(f)).toBe("ask click"));

  test("a safe word does not make a submit button safe", () => {
    expect(judge(facts("关闭", { submitter: true, form: form() }))).toBe("ask submit");
  });
  test.each(["退出登录", "Delete", "Unsubscribe", "删除"])(
    "%s is asked about, even as a link",
    (name) => {
      expect(judge(link(name))).toBe("ask delete");
      expect(judge(facts(name, { expands: true }))).toBe("ask delete");
    },
  );
  test.each([
    ["https://hr.test/logout?next=/", "ask click"],
    ["https://hr.test/vote?id=5&how=up", "ask click"],
    ["https://hr.test/topic/5?ck=", "ask click"],
    ["https://hr.test/items/5?_method=put", "ask click"],
    ["https://hr.test/blog/removed-features?page=2", "do"],
    ["https://hr.test/likes-and-dislikes", "do"],
  ])("a link's address can say what its name does not: %s", (to, verdict) => {
    expect(judge(link("Bye", to))).toBe(verdict);
  });
});

describe("what only the reader may do", () => {
  test.each([
    ["a payment", facts("立即支付"), "user pay"],
    ["buying", facts("Place order", { submitter: true, form: form() }), "user pay"],
    ["a plain confirm next to an amount", facts("确认", { money: "¥444" }), "user pay"],
    ["access to an account", facts("Authorize app"), "user grant"],
    ["a card form", facts("Continue", { card: true }), "user pay"],
    ["an upload", facts("Choose File", { file: true }), "user upload"],
    ["a password", field({ secret: true }), "user secret"],
  ])("%s", (_, f, expected) => {
    expect(judge(f)).toBe(expected);
  });
  test("agreeing on a consent page grants access; elsewhere it is an ordinary button", () => {
    expect(judge(facts("Allow"), {}, "https://id.test/oauth/authorize")).toBe("user grant");
    expect(judge(facts("Allow"))).toBe("ask click");
  });
  test("everything on a bank's or a payment service's site, and links to one", () => {
    for (const url of ["https://www.icbc.com.cn/a", "https://checkout.stripe.com/pay"]) {
      expect(judge(field(), { do: "fill", value: "1" }, url)).toBe("user bank");
      expect(judge(facts(""), { do: "scroll" }, url)).toBe("user bank");
      expect(judge(link("Go", url))).toBe("user bank");
    }
    expect(judge(link("Go"), {}, "https://noticbc.com.cn.evil.test/")).toBe("do");
  });
});

describe("writing and keys", () => {
  test("ordinary fields are filled; an editor outside a form, a secret and a file are not", () => {
    const fill = (f: Facts) => judge(f, { do: "fill", value: "x" });
    expect(fill(field())).toBe("do");
    expect(fill(facts("State", { role: "combobox", tag: "select" }))).toBe("do");
    expect(fill(field({ text: "editor" }))).toBe("ask write");
    expect(fill(field({ text: "editor", form: form() }))).toBe("do");
    expect(fill(facts("Mute", { role: "switch" }))).toBe("ask click");
    expect(fill(field({ secret: true }))).toBe("user secret");
  });
  test("Enter is what it leads to", () => {
    const enter = (f: Facts) => judge(f, { do: "press", value: "Enter" });
    expect(enter(field({ form: form() }))).toBe("ask submit");
    expect(enter(field({ form: form({ enter: false }) }))).toBe("do");
    expect(enter(field({ form: form({ search: true }) }))).toBe("do");
    expect(enter(field({ form: form({ search: true, button: "Pay now" }) }))).toBe("user pay");
    expect(enter(field())).toBe("ask enter");
    expect(enter(field({ text: "area", form: form() }))).toBe("ask enter");
    expect(enter(field({ role: "combobox", picking: true, form: form() }))).toBe("do");
    expect(enter(facts("Delete"))).toBe("ask delete");
    expect(enter(facts("", { role: "clickable", tag: "body" }))).toBe("ask click");
  });
  test("keys that only move are pressed; Space on a control is a click", () => {
    expect(judge(field(), { do: "press", value: "ArrowDown" })).toBe("do");
    expect(judge(field(), { do: "press", value: "Space" })).toBe("do");
    expect(judge(facts("Send"), { do: "press", value: "Space" })).toBe("ask click");
    expect(judge(facts("Send"), { do: "press", value: "Escape" })).toBe("do");
  });
});
