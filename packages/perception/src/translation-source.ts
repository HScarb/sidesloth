import { BLOCK_SELECTOR, collapse, SKIPPED } from "./blocks";
import { isTranslationHost } from "./translation-host";

export const feedback = "[role='alert' i],[role='status' i],[aria-live]";
export const controls = "button,label,legend,[role='button' i],[role='menuitem' i],[role='tab' i]";
export const links = "a,[role='link' i]";
const navigation =
  "nav,menu,[role='navigation' i],[role='menubar' i],[role='menu' i],[role='toolbar' i]";
export const blocks = `${BLOCK_SELECTOR},caption,${navigation},${controls},${links},${feedback}`;
const skip = `${[...SKIPPED].filter((tag) => tag !== "button").join(",")},pre,summary,details:not([open]),
  [hidden],[inert],[aria-hidden="true" i],[contenteditable]:not([contenteditable="false" i]),
  [translate="no" i],.notranslate,.katex,.MathJax,mjx-container,[role='math' i],
  .sr-only,.visually-hidden,.screen-reader-text,
  [role='textbox' i],[role='searchbox' i],[role='combobox' i],[role='listbox' i],
  [role='checkbox' i],[role='radio' i],[role='switch' i],[role='slider' i],[role='spinbutton' i]`;
const code = "code,kbd,samp";
const separate = /^(block|(?:inline-)?(?:flex|grid)|flow-root|list-item)$/;

// Form controls can mask even parentElement and ownerDocument on their form.
export const form = (node: Node) =>
  typeof HTMLFormElement !== "undefined" && node instanceof HTMLFormElement;
export const parentOf = (node: Node): Element | null =>
  form(node) ? Reflect.get(Node.prototype, "parentElement", node) : node.parentElement;
const nextOf = (node: Node): ChildNode | null =>
  form(node) ? Reflect.get(Node.prototype, "nextSibling", node) : node.nextSibling;
export const documentOf = (el: Element): Document =>
  form(el) ? Reflect.get(Element.prototype, "ownerDocument", el) : el.ownerDocument;
export const is = (el: Element, selector: string) =>
  form(el) ? Element.prototype.matches.call(el, selector) : el.matches(selector);
export const closest = (el: Element, selector: string) =>
  form(el) ? Element.prototype.closest.call(el, selector) : el.closest(selector);
export const bounds = (el: Element) =>
  form(el) ? Element.prototype.getBoundingClientRect.call(el) : el.getBoundingClientRect();
export const isBlock = (el: Element) => is(el, blocks);

function rendered(el: Element, inline = false) {
  if (
    !(form(el) ? Element.prototype.checkVisibility : el.checkVisibility).call(el, {
      checkVisibilityCSS: true,
      checkOpacity: true,
      visibilityProperty: true,
      opacityProperty: true,
    })
  )
    return false;
  const style = documentOf(el).defaultView?.getComputedStyle(el);
  if (
    !style ||
    (style.clip && style.clip !== "auto") ||
    (style.clipPath && style.clipPath !== "none")
  )
    return false;
  if (inline && (style.position === "absolute" || style.position === "fixed")) return false;
  if (/hidden|clip/.test(style.overflowX) || /hidden|clip/.test(style.overflowY)) {
    const box = bounds(el);
    if (box.width <= 1 || box.height <= 1) return false;
  }
  return style;
}

export type Source = {
  text: string;
  values: string[];
  key: Node;
  parent: Element;
  first: Node;
  last: Node;
  partial: boolean;
  split: boolean;
  multiline: boolean;
  allowUnchanged: boolean;
  region: Element | null;
};

export function inView(block: Element, { parent, first, last, partial }: Source, view: Window) {
  if (!partial) return true;
  const range = documentOf(block).createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  return intersects(range.getBoundingClientRect(), parent, view);
}

// A wide row can be wholly visible to its own children but clipped by a scroller above it.
export function intersects(box: DOMRect, parent: Element, view: Window) {
  let top = Math.max(0, box.top),
    left = Math.max(0, box.left);
  let bottom = Math.min(view.innerHeight, box.bottom),
    right = Math.min(view.innerWidth, box.right);
  if (bottom <= top || right <= left) return false;
  for (let el: Element | null = parent; el; el = parentOf(el)) {
    const css = view.getComputedStyle(el);
    const x = css.overflowX && css.overflowX !== "visible";
    const y = css.overflowY && css.overflowY !== "visible";
    if (!x && !y) continue;
    const clip = bounds(el);
    if (x) {
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
    }
    if (y) {
      top = Math.max(top, clip.top);
      bottom = Math.min(bottom, clip.bottom);
    }
    if (bottom <= top || right <= left) return false;
  }
  return true;
}

// The outer sentence and the link must agree, including after translations appear.
function independent(link: Element, display: string) {
  if (separate.test(display) || closest(link, navigation) || is(link, controls)) return true;
  let remaining = 512;
  for (let child = link.firstElementChild; child; child = child.nextElementSibling) {
    if (--remaining < 0 || isBlock(child)) return true;
  }
  for (let node = link; ; ) {
    const parent = parentOf(node);
    if (!parent) return true;
    if (is(parent, "h1,h2,h3,h4,h5,h6")) return false;
    const layout = documentOf(parent).defaultView?.getComputedStyle(parent).display ?? "";
    if (/flex|grid/.test(layout)) return true;
    const children: NodeListOf<ChildNode> = form(parent)
      ? Reflect.get(Node.prototype, "childNodes", parent)
      : parent.childNodes;
    for (const sibling of children) {
      if (sibling === node || isTranslationHost(sibling as Element)) continue;
      if (--remaining < 0) return false;
      if (sibling.nodeType === 3 && sibling.nodeValue?.trim()) return false;
      if (sibling.nodeType !== 1) continue;
      const el = sibling as Element;
      if (!isBlock(el) && !is(el, skip)) return false;
    }
    if (isBlock(parent) || separate.test(layout)) return true;
    node = parent;
  }
}

export function readBlock(block: Element): Source[] {
  const maxNodes = 512;
  if (!isBlock(block) || closest(block, `${skip},${code}`)) return [];
  const style = rendered(block);
  if (!style || (is(block, links) && !independent(block, style.display))) return [];
  const region = closest(block, feedback);
  const compact = is(block, `${controls},${links},${navigation}`);
  const heading = is(block, "h1,h2,h3,h4,h5,h6,[role='heading' i]");
  const sources: Source[] = [];
  let values: string[] = [];
  let plain = "";
  let text = "";
  const protect = (value: string) => `{{${values.push(value) - 1}}}`;
  const flush = () => {
    // Protect tokens split across markup, and stray braces adjacent to a token.
    text += plain.replace(/\{\{\d+\}\}|[{}]/g, protect);
    plain = "";
  };
  let first: Node | undefined;
  let last: Node | undefined;
  let lineBreak = false;
  let multiline = false;
  const finish = (parent: Element, split: boolean, firstRun: boolean) => {
    flush();
    multiline ||= /[\r\n]/.test(text.trim());
    text = collapse(text);
    if (first && last && /\p{L}/u.test(text) && !/^https?:\/\/\S+$/i.test(text)) {
      const key = firstRun ? parent : last;
      const label =
        !compact &&
        is(parent, "span") &&
        !region &&
        text.length <= 24 &&
        !multiline &&
        text.split(" ").length <= 4;
      sources.push({
        text,
        values,
        parent,
        first,
        last,
        key,
        split,
        multiline,
        region,
        allowUnchanged: heading || label,
        partial: split || compact || parent !== block || /flex/.test(style.display),
      });
    }
    first = last = undefined;
    lineBreak = multiline = false;
    text = "";
    values = [];
  };

  // Share the budget across visual blocks without separate intersection observers.
  let remaining = maxNodes;
  function runs(parent: Element, display: string, depth: number): boolean {
    const columns = /flex|grid/.test(display);
    const grid = display.includes("grid");
    let split = false;
    const boundary = (end = false) => {
      finish(parent, split || !end, !split);
      split = true;
    };
    function visit(node: Node, anchor: Node, level: number, literal: boolean): boolean {
      if (isTranslationHost(node as Element)) return true;
      if (--remaining < 0 || level > 32) return false;
      if (form(node)) {
        boundary();
        return true;
      }
      const direct = anchor === node;
      if (node.nodeType === 3) {
        if (grid && direct) return true;
        const value = node.nodeValue ?? "";
        if (value.trim()) {
          first ??= anchor;
          last = node;
          lineBreak = false;
        }
        plain += value;
        return true;
      }
      if (node.nodeType !== 1) return true;
      const el = node as Element;
      if (is(el, skip)) {
        if (is(block, "label") && is(el, "input,textarea,select,output,[contenteditable]"))
          boundary();
        return true;
      }
      const link = is(el, links);
      if (!link && isBlock(el)) {
        if (!literal) boundary();
        return true;
      }
      const css = rendered(el, true);
      if (!css) return true;
      if (link && independent(el, css.display)) {
        if (!literal) boundary();
        return true;
      }
      if (el.localName === "br") {
        if (direct && lineBreak) boundary();
        else {
          plain += " ";
          multiline = true;
        }
        lineBreak = direct;
        return true;
      }
      if (!literal && direct && (columns || separate.test(css.display) || is(parent, navigation))) {
        boundary();
        if (el.matches(code)) return true;
        return runs(el, css.display, level + 1);
      }
      const inlineCode = !literal && el.matches(code);
      if (inlineCode) flush();
      for (let child = el.firstChild; child; child = nextOf(child)) {
        if (!visit(child, anchor, level + 1, literal || inlineCode)) return false;
      }
      if (inlineCode && plain) {
        text += protect(plain);
        plain = "";
      }
      return true;
    }
    const start: ChildNode | null = form(parent)
      ? Reflect.get(Node.prototype, "firstChild", parent)
      : parent.firstChild;
    for (let node = start; node; node = nextOf(node)) {
      if (!visit(node, node, depth, false)) return false;
    }
    boundary(true);
    return true;
  }
  return runs(block, style.display, 0) ? sources : [];
}
