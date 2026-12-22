/**
 * Whether a step may simply be done, is asked about, or is left to the reader.
 * The model has read the page and may have been talked into anything, so this
 * is decided here from facts, and what is not known to be safe is asked about.
 *
 * The word lists are adapted from nanobrowser
 * src/browser-control/core/interaction/classify.ts at 09ffdf4, Apache-2.0.
 * Changed: words only ever make a step stricter, never prove that it is safe.
 */
import type { Facts, PageStep } from "@sidesloth/actions";
import { parseUrl } from "@sidesloth/actions/url";
import { isBank } from "./banks";

export type AskKind = "submit" | "delete" | "write" | "enter" | "click";
export type UserReason = "secret" | "pay" | "grant" | "upload" | "bank";
export type Verdict =
  { do: "act"; search?: true } | { do: "ask"; kind: AskKind } | { do: "user"; why: UserReason };

const act: Verdict = { do: "act" };
const ask = (kind: AskKind): Verdict => ({ do: "ask", kind });
const user = (why: UserReason): Verdict => ({ do: "user", why });

/** English phrases match whole words, Chinese ones anywhere. */
const words = (english: string, chinese: string) =>
  new RegExp(
    `\\b(?:${english.split(", ").join("|").replaceAll(" ", "\\s*")})\\b|${chinese.split(" ").join("|")}`,
    "i",
  );

const PAY = words(
  "pay, payment, pay now, buy, buy now, purchase, checkout, check out, place order, place the order, order now, complete order, complete purchase, complete booking, book now, subscribe, donate, confirm and pay, transfer money, top up",
  "付款 支付 购买 下单 提交订单 结账 结算 充值 订阅 转账 汇款 捐款 打赏",
);
const GRANT = words(
  "authorize, authorise, allow access, grant access, give access",
  "授权 允许访问 授予访问",
);
const DELETE = words(
  "delete, remove, discard, deactivate, destroy, erase, purge, trash, unsubscribe, cancel subscription, cancel my subscription, cancel account, cancel membership, cancel order, close account, log out, logout, log off, sign out, signout",
  "删除 移除 清空 注销 退订 取消订阅 退出 登出 解绑 解除绑定",
);
/** Links that act when they are followed: votes, sign-outs, one-click unsubscribing. */
const ACTING_PATH =
  /(?:^|[/_.-])(?:log-?_?out|sign-?_?out|unsubscribe|delete|remove|destroy|deactivate|vote|upvote|downvote|like|unfollow|add-?_?to-?_?cart|buy|approve|confirm)(?:$|[/_.-])/i;
/** A page only needs proof of who is asking for something that has an effect. */
const PROOF =
  /^(?:auth|ck|csrf.*|xsrf.*|.*_token|token|nonce|_method|formhash|sesskey|action|do)$/i;
function acts(link: string) {
  const url = parseUrl(link);
  if (!url) return false;
  // Some sites write their parameters into the path.
  const keys = [...`${url.pathname}${url.search}`.matchAll(/[?&/;]([\w-]+)=/g)];
  return ACTING_PATH.test(url.pathname) || keys.some(([, key = ""]) => PROOF.test(key));
}
const AFFIRMATIVE = /^(?:allow|continue|accept|approve|agree|yes)\b|^(?:允许|继续|接受|同意|批准)/i;
const CONFIRM =
  /^(?:confirm|ok|okay|continue|next|proceed|agree|submit|yes)\b|^(?:确认|确定|继续|下一步|提交)/i;
const CONSENT_PATH = /oauth|authori[sz]e|consent/i;

const SAFE_NAMES = new Set(
  (
    "取消 关闭 编辑 查看 详情 更多 筛选 上一页 下一页 " +
    "cancel close edit view details more filter filters previous next"
  ).split(" "),
);
/** They choose something; none of them does it. */
const FIELDS = new Set(
  "textbox searchbox combobox listbox option checkbox radio switch tab slider spinbutton gridcell".split(
    " ",
  ),
);
const TOGGLES = new Set(["checkbox", "radio", "switch"]);

const onConsentPage = (url: string) => CONSENT_PATH.test(parseUrl(url)?.pathname ?? "");

/** Steps the reader keeps for themselves, by what the control is called. */
function reserved(name: string, money: string, url: string): Verdict | null {
  if (PAY.test(name) || (CONFIRM.test(name) && money)) return user("pay");
  if (GRANT.test(name) || (AFFIRMATIVE.test(name) && onConsentPage(url))) return user("grant");
  return null;
}

function click(facts: Facts, url: string): Verdict {
  const { role, form, link } = facts;
  const name = facts.name.trim();
  if (link && isBank(link)) return user("bank");
  if (!link && !FIELDS.has(role)) {
    const kept = reserved(name, facts.money, url);
    if (kept) return kept;
  }
  if (facts.submitter) return form?.search ? { do: "act", search: true } : ask("submit");
  if (DELETE.test(name)) return ask("delete");
  if (link && acts(link)) return ask("click");
  if (link || facts.text || facts.expands) return act;
  if (["tab", "option", "gridcell", "combobox", "listbox"].includes(role)) return act;
  if (TOGGLES.has(role) && form) return act;
  return SAFE_NAMES.has(name.toLowerCase()) ? act : ask("click");
}

function enter(facts: Facts, url: string): Verdict {
  const { text, form } = facts;
  if (facts.picking) return act;
  if (!text) return click(facts, url);
  // Chats and comment boxes send on Enter, and nothing on the page says so.
  if (text !== "line" || !form) return ask("enter");
  if (!form.enter) return act;
  const kept = reserved(form.button.trim(), facts.money, url);
  if (kept) return kept;
  if (DELETE.test(form.button)) return ask("delete");
  return form.search ? { do: "act", search: true } : ask("submit");
}

export function classify(step: PageStep, facts: Facts, url: string): Verdict {
  if (isBank(url)) return user("bank");
  if (["hover", "scroll", "wait"].includes(step.do)) return act;
  if (facts.secret) return user("secret");
  if (facts.file) return user("upload");
  if (facts.card) return user("pay");
  if (step.do === "click") return click(facts, url);
  if (step.do === "press") {
    if (step.value === "Enter") return enter(facts, url);
    return step.value === "Space" && !facts.text ? click(facts, url) : act;
  }
  if (facts.text === "editor" && !facts.form) return ask("write");
  return TOGGLES.has(facts.role) && !facts.form ? ask("click") : act;
}
