/**
 * Roles and accessible names. Adapted from Playwright packages/injected/src/roleUtils.ts
 * at 3e38e4b, Copyright (c) Microsoft Corporation, Apache-2.0. Changed: only the
 * roles a reader can act on, no CSS generated content, no description or caches.
 */
import {
  childrenOf,
  collapse,
  isElement,
  isInput,
  isLabel,
  isRendered,
  isSelect,
  isText,
  isTextarea,
  styleOf,
  tagOf,
} from "./dom";

const ROLES = new Set(
  (
    "alert alertdialog button checkbox combobox dialog grid gridcell heading img link listbox listitem menu menubar " +
    "menuitem menuitemcheckbox menuitemradio option progressbar radio row searchbox slider spinbutton status switch tab " +
    "table tabpanel textbox toolbar tooltip tree treeitem"
  ).split(" "),
);
const INPUT_ROLES: Record<string, string> = {
  button: "button",
  checkbox: "checkbox",
  file: "button",
  image: "button",
  number: "spinbutton",
  radio: "radio",
  range: "slider",
  reset: "button",
  search: "searchbox",
  submit: "button",
};
const FROM_CONTENT = new Set(
  "button checkbox gridcell heading link listitem menuitem menuitemcheckbox menuitemradio option radio row switch tab tooltip treeitem".split(
    " ",
  ),
);

export const isEditor = (element: Element) =>
  (element as HTMLElement).isContentEditable === true && !isInput(element) && !isTextarea(element);

/** A label stands in for a checkbox, radio or file field that the page has hidden behind it. */
export function subjectOf(element: Element): Element {
  return isLabel(element) && element.control ? element.control : element;
}

export function roleOf(target: Element): string {
  const element = subjectOf(target);
  const given = (element.getAttribute("role") ?? "").toLowerCase().split(/\s+/);
  const explicit = given.find((role) => ROLES.has(role));
  if (explicit) return explicit;
  if (isInput(element)) {
    const role = INPUT_ROLES[element.type];
    return role ?? (element.getAttribute("list") ? "combobox" : "textbox");
  }
  if (isSelect(element)) return element.multiple || element.size > 1 ? "listbox" : "combobox";
  const tag = tagOf(element);
  if (isTextarea(element) || isEditor(element)) return "textbox";
  if (tag === "button" || tag === "summary") return "button";
  if ((tag === "a" || tag === "area") && element.hasAttribute("href")) return "link";
  if (/^h[1-6]$/.test(tag)) return "heading";
  if (tag === "option") return "option";
  if (tag === "dialog") return "dialog";
  if (tag === "tr") return "row";
  if (tag === "li") return "listitem";
  return "";
}

function idRefs(element: Element, attribute: string): Element[] {
  const root = element.getRootNode() as Document | ShadowRoot;
  return (element.getAttribute(attribute) ?? "")
    .split(/\s+/)
    .flatMap((id) => (id && root.getElementById?.(id)) || []);
}

/** The value of a field that sits inside another control's label. */
function embedded(element: Element) {
  if (isSelect(element)) return element.selectedOptions[0]?.text ?? "";
  if (isTextarea(element)) return element.value;
  if (!isInput(element) || ["checkbox", "radio", "hidden", "password"].includes(element.type))
    return "";
  return element.value;
}

const SILENT = new Set(["script", "style", "noscript", "template", "head"]);

function contentOf(element: Element, seen: Set<Element>): string {
  let text = "";
  for (const child of childrenOf(element)) {
    if (isText(child)) text += child.data;
    else if (isElement(child)) text += alternative(child, seen, false);
  }
  return text;
}

function alternative(element: Element, seen: Set<Element>, referenced: boolean): string {
  if (seen.has(element) || SILENT.has(tagOf(element))) return "";
  seen.add(element);
  if (!referenced) {
    if (element.getAttribute("aria-hidden") === "true") return "";
    if (!isRendered(element, { visibilityProperty: true })) return "";
  }
  const label = element.getAttribute("aria-label");
  if (label?.trim()) return ` ${label} `;
  const tag = tagOf(element);
  if (tag === "img") return ` ${element.getAttribute("alt") ?? ""} `;
  if (tag === "svg") return ` ${element.querySelector(":scope > title")?.textContent ?? ""} `;
  if (isInput(element) || isSelect(element) || isTextarea(element)) return ` ${embedded(element)} `;
  const text = contentOf(element, seen) || (element.getAttribute("title") ?? "");
  // Neighbouring blocks are separate words even when the markup has no space.
  return tag !== "br" && styleOf(element).display === "inline" ? text : ` ${text} `;
}

export const textOf = (element: Element) => collapse(contentOf(element, new Set([element])));

function labelled(element: Element) {
  const labels = (element as HTMLInputElement).labels;
  if (!labels?.length) return "";
  // The field itself is in many labels: its own value is not its name.
  return collapse([...labels].map((l) => alternative(l, new Set([element]), true)).join(" "));
}

const attribute = (element: Element, name: string) => collapse(element.getAttribute(name) ?? "");

function fieldName(element: Element) {
  if (isInput(element) && ["button", "submit", "reset"].includes(element.type)) {
    const standard = { submit: "Submit", reset: "Reset" }[element.type] ?? "";
    return collapse(element.value) || attribute(element, "title") || standard;
  }
  return (
    labelled(element) ||
    attribute(element, "alt") ||
    attribute(element, "title") ||
    attribute(element, "placeholder")
  );
}

export function nameOf(target: Element): string {
  const element = subjectOf(target);
  const by = idRefs(element, "aria-labelledby");
  const referenced = collapse(by.map((ref) => alternative(ref, new Set(), true)).join(" "));
  if (referenced) return referenced;
  const label = attribute(element, "aria-label");
  if (label) return label;
  if (isInput(element) || isSelect(element) || isTextarea(element)) return fieldName(element);
  if (isEditor(element))
    return attribute(element, "aria-placeholder") || attribute(element, "data-placeholder");
  const role = roleOf(element);
  const content = !role || FROM_CONTENT.has(role) ? textOf(element) : "";
  return content || labelled(element) || attribute(element, "title");
}
