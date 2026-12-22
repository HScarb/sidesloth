// What a step is about to touch, for the background to judge. Nothing here
// decides anything: names and roles are the page's own words.
import { isDisabled, isToggle, named, plain, safeValue } from "./describe";
import { closest, closestTo, collapse, cut, isInput, isRendered, isTextarea, tagOf } from "./dom";
import { isEditor, nameOf, roleOf, subjectOf, textOf } from "./names";
import { asksForCard, isSecret } from "./secrets";
import type { Facts, FormFacts } from "./types";

const MAX_FIELDS = 40;
const FIELD_CHARS = 500;
const ROW_CHARS = 200;
const MONEY =
  /(?:[¥￥$€£]|\b(?:USD|CNY|RMB|EUR|GBP|HK\$))\s?\d[\d,.]*|\d[\d,.]*\s?(?:元|美元|港币|USD|CNY|RMB|EUR|GBP)(?![a-z])/i;
const SEARCH_NAME = /^(?:q|s|wd|kw|query|search|keywords?|search_?(?:query|term|text))$/i;
/** Input types that send the form when Enter is pressed in them. */
const ENTER_SUBMITS = new Set(
  "text search tel url email password date month week time datetime-local number".split(" "),
);
const TEXT_TYPES = new Set("text search tel url email password number".split(" "));

export function textKind(element: Element): Facts["text"] {
  if (isInput(element)) return TEXT_TYPES.has(element.type) ? "line" : null;
  if (isTextarea(element)) return "area";
  return isEditor(element) ? "editor" : null;
}

const formOf = (element: Element) =>
  ((element as HTMLInputElement).form as HTMLFormElement | null | undefined) ??
  (closestTo(element, "form") as HTMLFormElement | null);

const isSubmitter = (element: Element) =>
  isInput(element)
    ? element.type === "submit" || element.type === "image"
    : tagOf(element) === "button" && (element as HTMLButtonElement).type === "submit";

/** Form.elements can be shadowed by a field called "elements". */
const elementsOf = (form: HTMLFormElement): Element[] =>
  Array.from(
    Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements")?.get?.call(form) ?? [],
  );

export function defaultButton(form: HTMLFormElement) {
  return elementsOf(form).find(isSubmitter) as HTMLButtonElement | HTMLInputElement | undefined;
}

/** HTML's implicit submission: a button that works, or a single field and no button. */
export function enterSubmits(form: HTMLFormElement) {
  const button = defaultButton(form);
  if (button) return !button.disabled;
  return elementsOf(form).filter((e) => isInput(e) && ENTER_SUBMITS.has(e.type)).length <= 1;
}

/** One line of text to look something up. The method proves nothing: scripts send forms without one. */
function isSearch(form: HTMLFormElement) {
  const fields = elementsOf(form).filter((e) => textKind(e) !== null && isRendered(e));
  const [field] = fields;
  if (!field || fields.length > 1 || !isInput(field) || isSecret(field)) return false;
  if (elementsOf(form).some((e) => isInput(e) && e.type === "file")) return false;
  return (
    field.type === "search" ||
    SEARCH_NAME.test(field.name) ||
    closestTo(form, 'search, [role="search"]') !== null
  );
}

function fieldsOf(form: HTMLFormElement): FormFacts["fields"] {
  const shown = elementsOf(form).filter(
    (e) => !isSubmitter(e) && tagOf(e) !== "button" && tagOf(e) !== "fieldset" && isRendered(e),
  );
  // Editors are not form elements, but the reader sees them as part of it.
  const editors = [...form.querySelectorAll("[contenteditable]")].filter(isEditor);
  return [...shown, ...editors].slice(0, MAX_FIELDS).map((element) => {
    const name = cut(nameOf(element) || (element.getAttribute("name") ?? ""), 100);
    if (isToggle(element)) return [name, isInput(element) && element.checked ? "✓" : "–"];
    const value = safeValue(element);
    if (value && "filled" in value) return [name, value.filled ? "••••••" : ""];
    return [name, cut(value?.value ?? "", FIELD_CHARS)];
  });
}

const attributeOf = (element: Element, name: string) =>
  Element.prototype.getAttribute.call(element, name);

function formFacts(form: HTMLFormElement, submitter?: Element): FormFacts {
  const button = defaultButton(form);
  const from = submitter ?? button;
  const target = from?.getAttribute("formaction") ?? attributeOf(form, "action") ?? "";
  const { baseURI, URL: page } = form.ownerDocument;
  const method = from?.getAttribute("formmethod") ?? attributeOf(form, "method") ?? "get";
  return {
    method: method.toLowerCase(),
    action: URL.canParse(target || page, baseURI) ? new URL(target || page, baseURI).href : page,
    search: isSearch(form),
    enter: enterSubmits(form),
    button: button ? cut(nameOf(button), 100) : "",
    fields: fieldsOf(form),
  };
}

/** Goes to another address by itself. One that is told to do more is judged as a button. */
function linkOf(element: Element): string | null {
  const link = closestTo(element, "a[href], area[href]") as HTMLAnchorElement | null;
  if (!link || link.hasAttribute("download") || link.hasAttribute("ping")) return null;
  if (link.getAttribute("role") && link.getAttribute("role") !== "link") return null;
  if (["onclick", "data-method", "data-confirm", "data-remote"].some((a) => link.hasAttribute(a)))
    return null;
  const given = link.getAttribute("href")?.trim() ?? "";
  if (!given || given === "#" || given === "#!") return null;
  return /^https?:/.test(link.href) ? link.href : null;
}

const rowOf = (element: Element) =>
  closestTo(element, 'tr, [role="row"], li, [role="listitem"], [role="treeitem"]');

function moneyNear(element: Element) {
  const near = closestTo(
    element,
    'form, dialog, [role="dialog"], [role="alertdialog"], tr, li, section, article, aside',
  );
  return MONEY.exec(cut(near?.textContent ?? "", 5000))?.[0] ?? "";
}

export function factsOf(target: Element): Facts {
  const element = subjectOf(target);
  const form = formOf(element);
  const submitter = isSubmitter(element) && form !== null;
  const row = rowOf(element);
  const link = linkOf(element);
  const expanded = element.getAttribute("aria-expanded");
  const popup = element.getAttribute("aria-haspopup");
  return {
    ...named(target),
    tag: tagOf(element),
    secret: isSecret(element),
    file: isInput(element) && element.type === "file",
    disabled: isDisabled(element),
    text: textKind(element),
    link,
    newTab:
      link !== null &&
      (closestTo(element, "a[href], area[href]")?.getAttribute("target") ??
        element.ownerDocument.querySelector("base")?.target) === "_blank",
    submitter,
    expands:
      expanded !== null || (popup !== null && popup !== "false") || tagOf(element) === "summary",
    picking:
      roleOf(element) === "combobox" &&
      expanded === "true" &&
      !!element.getAttribute("aria-activedescendant"),
    form: form && formFacts(form, submitter ? element : undefined),
    row: row ? cut(plain(collapse(textOf(row))), ROW_CHARS) : "",
    money: moneyNear(element),
    card: closest(element, (at) => tagOf(at) === "form" && asksForCard(at)) !== null,
  };
}
