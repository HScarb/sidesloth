/**
 * Fields whose value never leaves the page. Adapted from nanobrowser
 * src/browser-control/core/perception/masking.ts at 09ffdf4, Apache-2.0.
 * Changed: works on elements, with the Chinese names of the same fields.
 */
import { isInput } from "./dom";
import { nameOf, roleOf } from "./names";

const AUTOCOMPLETE = /(^|\s)(cc-|one-time-code)/;
const PASSWORD_AUTOCOMPLETE = /(^|\s)(?:current|new)-password/;
const NAME =
  /card.?num|cc.?num|credit.?card|cvv|cvc|csc\b|security.?code|one.?time.?(?:code|pass)|\b(?:otp|totp|2fa|mfa|pin)\b|two.?factor|verif(?:y|ication).?code|auth(?:entication|enticator|orization)?.?code|pass(?:code|word|wd)|密码|口令|验证码|校验码|动态码|卡号|安全码/i;

/** Digits only, 13 to 19 long, passing the Luhn check. */
export function looksLikeCard(value: string) {
  if (!/^[\d\s-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (const [i, digit] of [...digits].reverse().entries()) {
    const n = Number(digit) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

/** About the field, not what is in it. */
export function isSecret(element: Element) {
  if (isInput(element)) {
    if (element.type === "password") return true;
    if (["checkbox", "radio", "submit", "button", "reset", "search"].includes(element.type))
      return false;
  }
  const autocomplete = element.getAttribute("autocomplete") ?? "";
  if (AUTOCOMPLETE.test(autocomplete)) return true;
  // Ant Design puts new-password on every Select, only to keep the browser from filling it in.
  if (PASSWORD_AUTOCOMPLETE.test(autocomplete) && roleOf(element) !== "combobox") return true;
  return [element.getAttribute("name"), element.id, nameOf(element)].some(
    (text) => !!text && NAME.test(text),
  );
}

export const asksForCard = (root: ParentNode) =>
  root.querySelector('[autocomplete*="cc-number"], [autocomplete*="cc-csc"]') !== null;
