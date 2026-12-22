// How one control is written for the model: [a12] textbox "Phone" = "139" (required).
import { childrenOf, collapse, cut, isInput, isSelect, isTextarea } from "./dom";
import { isEditor, nameOf, roleOf, subjectOf } from "./names";
import type { Refs } from "./refs";
import { isSecret, looksLikeCard } from "./secrets";

const NAME_CHARS = 100;
const VALUE_CHARS = 200;
const OPTION_CHARS = 300;

export const CONTROLS =
  'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, ' +
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], ' +
  '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], ' +
  '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="combobox"], ' +
  '[role="textbox"], [role="searchbox"], [role="slider"], [role="spinbutton"], [role="treeitem"]';

/** Page text that would read as one of our own references. */
export const plain = (text: string) => text.replace(/\[(?=[a-z]{1,2}\d{1,5}\])/g, "[ ");
const quote = (text: string, limit: number) => JSON.stringify(cut(plain(collapse(text)), limit));

export const isToggle = (element: Element) =>
  (isInput(element) && ["checkbox", "radio"].includes(element.type)) ||
  ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].includes(roleOf(element));

export function isOn(element: Element) {
  if (isInput(element) && ["checkbox", "radio"].includes(element.type)) return element.checked;
  return element.getAttribute("aria-checked") === "true";
}

/** What is in the field, or null when it is not a field. The caller hides secrets. */
export function contentsOf(element: Element): string | null {
  if (isSelect(element)) return [...element.selectedOptions].map((o) => o.text.trim()).join(", ");
  if (isInput(element)) {
    if (["checkbox", "radio", "button", "submit", "reset", "image"].includes(element.type))
      return null;
    if (element.type === "file") return [...(element.files ?? [])].map((f) => f.name).join(", ");
    return element.value;
  }
  if (isTextarea(element)) return element.value;
  // biome-ignore lint/performance/useDomNodeTextContent: an editor's lines are blocks, which textContent runs together.
  if (isEditor(element)) return (element as HTMLElement).innerText.replace(/\n$/, "");
  return element.getAttribute("aria-valuetext") ?? element.getAttribute("aria-valuenow");
}

/** The value as it may leave the page: a secret is only filled or not. */
export function safeValue(element: Element): { value: string } | { filled: boolean } | null {
  const value = contentsOf(element);
  if (value === null) return null;
  return isSecret(element) || looksLikeCard(value) ? { filled: value !== "" } : { value };
}

function options(element: HTMLSelectElement) {
  let text = "";
  const all = [...element.options];
  for (const [i, option] of all.entries()) {
    const next = cut(plain(collapse(option.text)), NAME_CHARS);
    if (text.length + next.length > OPTION_CHARS) return `${text} (+${all.length - i} more)`;
    text += (text ? " | " : "") + next;
  }
  return text;
}

const HINTS: Record<string, string> = {
  date: "YYYY-MM-DD",
  "datetime-local": "YYYY-MM-DDTHH:MM",
  file: "file upload",
  month: "YYYY-MM",
  time: "HH:MM",
  week: "YYYY-Www",
};

export const isDisabled = (element: Element) =>
  element.matches(":disabled") || element.closest('[aria-disabled="true"], [inert]') !== null;

function states(element: Element) {
  const aria = (name: string) => element.getAttribute(`aria-${name}`);
  const result: string[] = [];
  if (isInput(element) && HINTS[element.type]) result.push(HINTS[element.type] ?? "");
  if (isDisabled(element)) result.push("disabled");
  if (isToggle(element)) result.push(isOn(element) ? "checked" : "not checked");
  if (aria("expanded")) result.push(aria("expanded") === "true" ? "expanded" : "collapsed");
  if (aria("pressed") === "true") result.push("pressed");
  if (aria("selected") === "true") result.push("selected");
  if (element.matches(":required") || aria("required") === "true") result.push("required");
  if (element.matches("input:read-only, textarea:read-only") && !isDisabled(element)) {
    // Also true of inputs that have no text at all, such as checkboxes.
    if (element.hasAttribute("readonly")) result.push("read-only");
  }
  if (aria("invalid") === "true") result.push("invalid");
  return result.length ? ` (${result.join(", ")})` : "";
}

/** A plain container that only happens to be clickable, with more in it than a name can hold. */
export function isWrapper(element: Element) {
  if (roleOf(element)) return false;
  if (element.querySelector(`${CONTROLS}, h1, h2, h3`)) return true;
  let size = 0;
  for (const child of childrenOf(element)) size += child.textContent?.length ?? 0;
  return size > NAME_CHARS;
}

/**
 * Ant Design marks up its options in a hidden copy of the list, and the ones
 * the reader sees say nothing. They are in the popup of a combobox that is open.
 */
function isInOpenList(element: Element) {
  const root = element.ownerDocument;
  const box = root.querySelector('[role="combobox"][aria-expanded="true"]');
  const id = box?.getAttribute("aria-controls") ?? box?.getAttribute("aria-owns");
  let popup = id ? root.getElementById(id) : null;
  if (!box || !popup) return false;
  while (
    popup.parentElement &&
    popup.parentElement !== root.body &&
    !popup.parentElement.contains(box)
  )
    popup = popup.parentElement;
  return popup.contains(element) && !popup.querySelector("a, button, input, textarea, form");
}

export type Named = { role: string; name: string };
export const named = (element: Element): Named => ({
  role: roleOf(element) || (isInOpenList(element) ? "option" : "clickable"),
  name: isWrapper(element) ? "" : cut(nameOf(element), NAME_CHARS),
});

export function describe(target: Element, letter: string, refs: Refs) {
  const element = subjectOf(target);
  const seen = named(target);
  let text = `[${letter}${refs.of(target, seen)}] ${seen.role}`;
  if (seen.name) text += ` ${quote(seen.name, NAME_CHARS + 1)}`;
  const value = safeValue(element);
  if (value && "filled" in value) text += value.filled ? " (filled)" : " (empty)";
  else if (value) text += ` = ${quote(value.value, VALUE_CHARS)}`;
  text += states(element);
  if (isSelect(element)) text += ` options: ${options(element)}`;
  return text;
}
