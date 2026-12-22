// What the reader sees now, line by line and in page order. Only the part
// near the screen is walked: everything further away is counted, not read.
import { yieldToPage } from "@sidesloth/perception/yield";
import { CONTROLS, describe, isWrapper, plain } from "./describe";
import {
  boxOf,
  childrenOf,
  collapse,
  cut,
  frameDocument,
  isAway,
  isElement,
  isLabel,
  isRendered,
  isText,
  styleOf,
  tagOf,
} from "./dom";
import { isEditor, roleOf, textOf } from "./names";
import type { Refs } from "./refs";
import type { View, ViewLine } from "./types";

const SLICE_MS = 4;
const LINE_CHARS = 400;
const MAX_LINES = 1500;
const MAX_HEADINGS = 60;
const SILENT = new Set(["script", "style", "noscript", "template", "head", "svg", "canvas"]);
const HEADINGS = "h1, h2, h3, h4, h5, h6";

type Options = {
  letter: string;
  refs: Refs;
  /** Only this element, all of it. */
  within?: Element;
  /** Only lines with this text, from the whole page. */
  find?: string;
  /** How many screens above and below to read. */
  reach?: number;
};
type Scope = {
  /** Keep blocks on one line: a table row, a short list item, a heading. */
  joined: boolean;
  /** Text here is already in a control's name. */
  muted: boolean;
  /** An outer element already shows the hand cursor. */
  pointer: boolean;
};
type Box = ReturnType<typeof boxOf>;

/** Screens between the box and what is on screen; negative above it. */
function distance(box: Box) {
  if (box.bottom < 0) return box.bottom / innerHeight;
  if (box.top > innerHeight) return (box.top - innerHeight) / innerHeight;
  return 0;
}

function createWalker({ letter, refs, find, within, reach = 1 }: Options) {
  const whole = find !== undefined || within !== undefined;
  const wanted = find && collapse(find).toLowerCase();
  const lines: ViewLine[] = [];
  let above = 0;
  let below = 0;
  let headings = 0;
  let line = "";
  let far = Number.POSITIVE_INFINITY;

  function flush() {
    const text = cut(collapse(line).replace(/^(?:\| ?)+|(?: ?\|)+$/g, ""), LINE_CHARS * 3);
    const empty = !/[^\s#|]/.test(text) || text === "row:";
    if (!empty && lines.length < MAX_LINES && (!wanted || text.toLowerCase().includes(wanted)))
      lines.push([text, Math.round(far * 10) / 10]);
    line = "";
    far = Number.POSITIVE_INFINITY;
  }
  function add(text: string, at: number) {
    line += text;
    far = Math.min(far, Math.abs(at));
  }
  /** Too far away to read: its headings, and how many controls it has. */
  function skip(element: Element, at: number) {
    const count = element.querySelectorAll(CONTROLS).length + Number(element.matches(CONTROLS));
    if (at < 0) above += count;
    else below += count;
    const found = element.matches(HEADINGS) ? [element] : element.querySelectorAll(HEADINGS);
    for (const heading of found) {
      if (headings >= MAX_HEADINGS) return;
      const text = isRendered(heading, { visibilityProperty: true }) && textOf(heading);
      if (!text) continue;
      headings++;
      flush();
      add(
        `${"#".repeat(Number(tagOf(heading)[1]))} ${plain(cut(text, 100))}`,
        distance(boxOf(heading)),
      );
      flush();
    }
  }

  function text(node: Text, parent: Element, at: number, scope: Scope) {
    if (scope.muted) return;
    if (!node.data.trim()) {
      if (node.data) line += " ";
      return;
    }
    if (!isRendered(parent, { visibilityProperty: true, opacityProperty: true })) return;
    const room = LINE_CHARS - (scope.joined ? 0 : line.length);
    if (room > 0) add(plain(cut(node.data.replace(/\s+/g, " "), room)), at);
  }

  function* children(element: Element, at: number, scope: Scope): Generator<void> {
    for (const child of childrenOf(element)) {
      if (isText(child)) text(child, element, at, scope);
      else if (isElement(child)) yield* visit(child, scope);
    }
  }

  /** Blocks go on lines of their own, unless a row or an item holds them together. */
  function* block(element: Element, at: number, scope: Scope, start = ""): Generator<void> {
    if (scope.joined) {
      line += " ";
      yield* children(element, at, scope);
      line += " ";
      return;
    }
    flush();
    line = start;
    yield* children(element, at, start ? { ...scope, joined: true } : scope);
    flush();
  }

  function* row(element: Element, scope: Scope): Generator<void> {
    flush();
    line = "row: ";
    for (const cell of childrenOf(element)) {
      if (!isElement(cell)) continue;
      yield* visit(cell, { ...scope, joined: true });
      line += " | ";
    }
    flush();
  }

  function* control(element: Element, at: number, scope: Scope): Generator<void> {
    // A link inside a sentence stays there.
    const inText =
      !scope.muted &&
      tagOf(element) === "a" &&
      [...(element.parentNode?.childNodes ?? [])].some((n) => isText(n) && n.data.trim());
    const alone = !scope.joined && !inText;
    if (alone) flush();
    add(` ${describe(element, letter, refs)} `, at);
    if (alone) flush();
    if (isWrapper(element)) yield* block(element, at, { ...scope, pointer: true });
    else if (!isEditor(element) && element.querySelector(CONTROLS))
      yield* children(element, at, { ...scope, muted: true, pointer: true });
  }

  function* frame(element: Element, at: number, scope: Scope): Generator<void> {
    const inner = frameDocument(element);
    if (inner?.body) return yield* block(inner.body, at, { ...scope, joined: false });
    flush();
    const source = (element as HTMLIFrameElement).src;
    const origin = URL.canParse(source) ? new URL(source).origin : "another site";
    add(`frame from ${origin} (its content cannot be read or used)`, at);
    flush();
  }

  function* visit(element: Element, scope: Scope): Generator<void> {
    yield;
    const tag = tagOf(element);
    if (SILENT.has(tag)) return;
    if (tag === "br") {
      if (scope.joined) line += " ";
      else flush();
      return;
    }
    if (!isRendered(element)) return;
    const box = boxOf(element);
    const at = distance(box);
    const near = whole || Math.abs(at) <= reach;
    // What overflows a box of a fixed height is not where the box is.
    if (!near && box.height > 0 && element.scrollHeight <= element.clientHeight + 1)
      return skip(element, at);
    const style = near || box.width <= 1 || box.height <= 1 ? styleOf(element) : null;
    if (style && isClipped(element, box, style)) return;
    if (tag === "iframe" || tag === "frame") return yield* frame(element, at, scope);
    const pointer = style?.cursor === "pointer";
    if (near && isControl(element, pointer && !scope.pointer))
      return yield* control(element, at, scope);
    const next = { ...scope, pointer: scope.pointer || pointer };
    if (isLabel(element) && element.control && isRendered(element.control))
      return yield* children(element, at, { ...next, muted: true });
    if (tag === "img") {
      const alt = collapse(element.getAttribute("alt") ?? "");
      if (alt && !scope.muted) add(` image ${JSON.stringify(plain(cut(alt, 100)))} `, at);
      return;
    }
    if (/^h[1-6]$/.test(tag))
      return yield* block(element, at, next, `${"#".repeat(Number(tag[1]))} `);
    if (!scope.joined && isRow(element)) return yield* row(element, next);
    if (!scope.joined && isItem(element)) return yield* block(element, at, next, " ");
    if (style?.display.startsWith("inline") || style?.display === "contents")
      return yield* children(element, at, next);
    yield* block(element, at, next);
  }

  return {
    visit,
    finish(): Pick<View, "lines" | "above" | "below"> {
      flush();
      return { lines, above, below };
    },
  };
}

function isControl(element: Element, pointer: boolean) {
  // A field kept only for the form's sake, behind the control the reader sees.
  if (element.matches('input[aria-hidden="true"], select[aria-hidden="true"]')) return false;
  if (element.matches(CONTROLS)) {
    // The attribute is on the editor; what is inside it is its text.
    return !element.matches('[contenteditable="false"]');
  }
  if (isLabel(element) && element.control) return !isRendered(element.control);
  // A clickable box around a control is that control.
  return pointer && !isLabel(element) && !(isWrapper(element) && !element.textContent?.trim());
}

/** Text for screen readers and collapsed panels: there, but the reader cannot see it. */
function isClipped(element: Element, box: Box, style: CSSStyleDeclaration) {
  if (isAway(box)) return true;
  if (box.width > 1 && box.height > 1) return false;
  if (element.matches("input, select, textarea")) return box.width === 0 && box.height === 0;
  return (
    style.display !== "contents" &&
    !style.display.startsWith("inline") &&
    style.overflow !== "visible"
  );
}

const isRow = (element: Element) =>
  roleOf(element) === "row" &&
  (element.textContent?.length ?? 0) <= LINE_CHARS * 2 &&
  !element.querySelector(`tr, [role="row"], form, ${HEADINGS}`);
const isItem = (element: Element) =>
  roleOf(element) === "listitem" &&
  (element.textContent?.length ?? 0) <= 200 &&
  !element.querySelector(`li, [role="listitem"], tr, form, ${HEADINGS}`);

export async function takeView(doc: Document, options: Options): Promise<View> {
  const walker = createWalker(options);
  const root = options.within ?? doc.body;
  const scope: Scope = { joined: false, muted: false, pointer: false };
  let started = performance.now();
  let count = 0;
  for (const _ of root ? walker.visit(root, scope) : []) {
    if (++count % 20 || performance.now() - started < SLICE_MS) continue;
    await yieldToPage();
    started = performance.now();
  }
  const page = doc.scrollingElement;
  const height = page?.scrollHeight ?? innerHeight;
  const screens = Math.max(1, Math.ceil(height / innerHeight - 0.05));
  const at = Math.min(screens, Math.floor((page?.scrollTop ?? 0) / innerHeight + 0.5) + 1);
  return { url: doc.URL, title: doc.title, screen: [at, screens], ...walker.finish() };
}
