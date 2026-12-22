/**
 * Carries out one step with the events a reader's hand would cause. The order
 * of a click and the ways to write into an editor are adapted from page-agent
 * packages/page-controller/src/actions.ts at d8dd334, Copyright (c) 2025
 * Alibaba Group Holding Limited, MIT. Changed: composed events across shadow
 * roots, native default actions for keys, editing commands before setters.
 */
import { contentsOf, isOn, isToggle } from "./describe";
import { closest, closestTo, contains, hitAt, isInput, isSelect, isTextarea, styleOf } from "./dom";
import { defaultButton, enterSubmits, textKind } from "./facts";
import { isEditor, roleOf, subjectOf } from "./names";
import type { Failure, Performed, StepError, Write } from "./types";

export const fail = (error: StepError, detail: string[] = []): Failure => ({
  ok: false,
  error,
  detail,
});
const done: Performed = { ok: true };

const centre = (element: Element) => {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

/** The point of an element that a click would reach, or what is in the way. */
export function reach(element: Element): { x: number; y: number; hit: Element } | Element | null {
  const box = element.getBoundingClientRect();
  const doc = element.ownerDocument;
  let cover: Element | null = null;
  for (const [fx, fy] of [
    [0.5, 0.5],
    [0.25, 0.5],
    [0.75, 0.5],
    [0.5, 0.25],
    [0.5, 0.75],
  ] as const) {
    const x = box.left + box.width * fx;
    const y = box.top + box.height * fy;
    const hit = hitAt(doc, x, y);
    if (!hit) continue;
    const label = closestTo(hit, "label") as HTMLLabelElement | null;
    if (contains(element, hit) || contains(hit, element) || label?.control === element)
      return { x, y, hit };
    cover ??= hit;
  }
  return cover;
}

let hovered: WeakRef<Element> | undefined;

function pointer(target: Element, type: string, x: number, y: number, buttons = 0) {
  const base = {
    bubbles: !/enter$|leave$/.test(type),
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    buttons,
    view: null,
  };
  return target.dispatchEvent(
    type.startsWith("pointer")
      ? new PointerEvent(type, { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true })
      : new MouseEvent(type, { ...base, detail: type === "click" ? 1 : 0 }),
  );
}

export function hover(element: Element) {
  const { x, y } = centre(element);
  const hit = hitAt(element.ownerDocument, x, y);
  const target = hit && contains(element, hit) ? hit : element;
  const before = hovered?.deref();
  if (before?.isConnected && before !== target)
    for (const type of ["pointerout", "pointerleave", "mouseout", "mouseleave"])
      pointer(before, type, x, y);
  hovered = new WeakRef(target);
  for (const type of [
    "pointerover",
    "pointerenter",
    "mouseover",
    "mouseenter",
    "pointermove",
    "mousemove",
  ])
    pointer(target, type, x, y);
  return { target, x, y };
}

export function click(element: Element): Performed {
  const point = reach(element);
  const { target: over, x, y } = hover(element);
  const target = point && "hit" in point && contains(element, point.hit) ? point.hit : over;
  pointer(target, "pointerdown", x, y, 1);
  if (pointer(target, "mousedown", x, y, 1)) focus(element);
  pointer(target, "pointerup", x, y);
  pointer(target, "mouseup", x, y);
  // The page may have replaced it while the button was down, as a real click would find.
  if (target.isConnected) pointer(target, "click", x, y);
  return done;
}

const sendFocus = (target: Element, types: string[], relatedTarget: Element | null) => {
  for (const type of types)
    target.dispatchEvent(
      new FocusEvent(type, {
        bubbles: type.startsWith("focus") && type !== "focus",
        composed: true,
        relatedTarget,
      }),
    );
};

/** Browsers move the focus in a window that has none without telling the page, which may depend on it. */
function focusOn(element: Element) {
  const doc = element.ownerDocument;
  const before = activeIn(doc);
  (element as HTMLElement).focus({ preventScroll: true });
  if (doc.hasFocus() || before === element || activeIn(doc) !== element) return;
  if (before?.isConnected) sendFocus(before, ["blur", "focusout"], element);
  sendFocus(element, ["focus", "focusin"], before);
}

function focus(element: Element) {
  const target = closest(element, (at) => (at as HTMLElement).tabIndex >= 0 || isEditor(at));
  if (target) focusOn(target);
}

const fire = (element: Element, type: string) =>
  element.dispatchEvent(new Event(type, { bubbles: true, composed: true }));

/** Around a framework that watches the property on the element itself. */
function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const native = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value");
  if (native?.set) native.set.call(element, value);
  else element.value = value;
  element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
}

/** A dialog, perhaps one that is still closing, takes the focus back to itself. */
const heldBack = (element: Element) => fail(element.ownerDocument.hidden ? "asleep" : "covered");

function fillText(element: HTMLInputElement | HTMLTextAreaElement, text: string): Performed {
  const value = isInput(element) ? text.replace(/[\r\n]+/g, " ") : text;
  const was = element.value;
  focusOn(element);
  if (activeIn(element.ownerDocument) !== element) return heldBack(element);
  if (textKind(element) && !(isInput(element) && element.type === "number")) {
    element.select();
    const doc = element.ownerDocument;
    if (value) doc.execCommand("insertText", false, value);
    else doc.execCommand("delete");
  }
  if (element.value !== value) setValue(element, value);
  const suggests = roleOf(element) === "combobox" || element.hasAttribute("aria-autocomplete");
  if (!suggests) fire(element, "change");
  // The browser drops what the type does not allow, such as words in a date.
  if (value && !element.value) return fail("bad-value");
  return { ok: true, was };
}

/**
 * An editor that keeps its own document listens for beforeinput and does the
 * rest itself. Editing commands do not send one, and would change the page
 * behind the back of such an editor. Others follow what the command does.
 */
function edit(element: Element, inputType: "insertText" | "insertParagraph" | "delete", data = "") {
  const type = inputType === "delete" ? "deleteContentBackward" : inputType;
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    inputType: type,
    data: data || null,
  };
  if (element.dispatchEvent(new InputEvent("beforeinput", init)))
    element.ownerDocument.execCommand(inputType, false, data);
}

/** Editors redraw later, so whether it worked is asked afterwards. paste is the second way. */
function fillEditor(element: HTMLElement, text: string, write: Write): Performed {
  const was = contentsOf(element) ?? "";
  const doc = element.ownerDocument;
  if (write === "select") {
    focusOn(element);
    if (activeIn(doc) !== element) return heldBack(element);
    doc.defaultView?.getSelection()?.selectAllChildren(element);
    // Sent with the next frame, and there are none in a tab that is not on screen.
    if (doc.hidden) doc.dispatchEvent(new Event("selectionchange"));
    // CodeMirror ignores the page's selection while the window lacks the focus, but not its own keys.
    key(element, "keydown", "a", ["KeyA", 65], true);
  } else if (write === "paste") {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    const paste = { bubbles: true, cancelable: true, composed: true, clipboardData };
    element.dispatchEvent(new ClipboardEvent("paste", paste));
  } else if (!text) edit(element, "delete");
  else
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      if (i) edit(element, "insertParagraph");
      if (line) edit(element, "insertText", line);
    }
  return { ok: true, was };
}

const norm = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

function fillSelect(element: HTMLSelectElement, value: string): Performed {
  const all = [...element.options];
  const wanted = norm(value);
  const option =
    all.find((o) => norm(o.text) === wanted) ?? all.find((o) => norm(o.value) === wanted);
  if (!option || option.disabled)
    return fail(
      "no-option",
      all.slice(0, 30).map((o) => o.text.trim()),
    );
  focusOn(element);
  if (element.multiple) for (const other of all) other.selected = other === option;
  else element.selectedIndex = option.index;
  fire(element, "input");
  fire(element, "change");
  return done;
}

export function fill(target: Element, value: string, write: Write): Performed {
  const element = subjectOf(target);
  if (isToggle(element)) {
    if (value !== "true" && value !== "false") return fail("bad-value", ["true", "false"]);
    if (isOn(element) === (value === "true")) return done;
    if (value === "false" && roleOf(element) === "radio") return fail("not-fillable");
    return click(target);
  }
  if (isSelect(element)) return fillSelect(element, value);
  if (isInput(element) || isTextarea(element)) {
    if (["file", "button", "submit", "reset", "image", "hidden"].includes(element.type))
      return fail("not-fillable");
    return element.readOnly ? fail("read-only") : fillText(element, value);
  }
  if (isEditor(element)) return fillEditor(element as HTMLElement, value, write);
  return fail("not-fillable");
}

const KEYS: Record<string, [code: string, keyCode: number, key?: string]> = {
  Enter: ["Enter", 13],
  Escape: ["Escape", 27],
  Tab: ["Tab", 9],
  Space: ["Space", 32, " "],
  ArrowUp: ["ArrowUp", 38],
  ArrowDown: ["ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36],
  End: ["End", 35],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
};

export function activeIn(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active) {
    const frame = (active as HTMLIFrameElement).contentDocument;
    const inner: Element | null | undefined = (frame ?? active.shadowRoot)?.activeElement;
    if (!inner) break;
    active = inner;
  }
  return active;
}

/** With the key for shortcuts held down when asked: Command on a Mac, Control elsewhere. */
function key(
  element: Element,
  type: string,
  key: string,
  [code, keyCode]: [string, number],
  shortcut = false,
) {
  const mac = /Mac/.test(navigator.platform);
  const init = {
    key,
    code,
    keyCode,
    which: keyCode,
    ctrlKey: shortcut && !mac,
    metaKey: shortcut && mac,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  return element.dispatchEvent(new KeyboardEvent(type, init));
}

export function press(target: Element, name: string): Performed {
  const known = KEYS[name];
  if (!known) return fail("bad-key", Object.keys(KEYS));
  const [code, keyCode, typedKey = name] = known;
  const element = subjectOf(target);
  if (activeIn(element.ownerDocument) !== element) focus(element);
  const send = (type: string) => key(element, type, typedKey, [code, keyCode]);
  const typed = typedKey === "Enter" || typedKey === " ";
  const proceed = send("keydown") && (!typed || send("keypress"));
  const result = proceed && element.isConnected ? defaultAction(element, typedKey) : done;
  if (element.isConnected) send("keyup");
  return result;
}

/** A made-up key press does nothing by itself: this is what the browser would have done. */
function defaultAction(element: Element, key: string): Performed {
  const text = textKind(element);
  if (key === "Tab") (element as HTMLElement).blur();
  else if (key === "Escape") {
    const dialog = closestTo(element, "dialog[open]") as HTMLDialogElement | null;
    if (dialog?.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
  } else if (key === "Enter" || key === " ") return activate(element, key, text);
  else if (!text && /^(?:Page|Home|End)/.test(key)) {
    const value = { PageUp: "up", PageDown: "down", Home: "top", End: "bottom" }[key] ?? "down";
    return scroll(null, value, element.ownerDocument);
  }
  return done;
}

function activate(element: Element, key: string, text: ReturnType<typeof textKind>): Performed {
  const doc = element.ownerDocument;
  if (key === " ") {
    if (text) doc.execCommand("insertText", false, " ");
    else if (isToggle(element) || roleOf(element) === "button") return click(element);
    return done;
  }
  if (text === "area") doc.execCommand("insertText", false, "\n");
  else if (text === "editor") edit(element, "insertParagraph");
  else if (element.matches("a[href], button, summary, input[type=submit], input[type=button]"))
    return click(element);
  else if (isInput(element) && element.form && enterSubmits(element.form)) {
    const button = defaultButton(element.form);
    if (button) button.click();
    else element.form.requestSubmit();
  }
  return done;
}

const scrolls = (element: Element) =>
  element.scrollHeight > element.clientHeight + 1 &&
  /auto|scroll|overlay/.test(styleOf(element).overflowY);

export function scroll(target: Element | null, value: string, doc: Document): Performed {
  const page = doc.scrollingElement ?? doc.documentElement;
  const middle = hitAt(doc, innerWidth / 2, innerHeight / 2);
  const box = target
    ? (closest(target, scrolls) ?? page)
    : page.scrollHeight > page.clientHeight + 1
      ? page
      : (closest(middle, scrolls) ?? page);
  const step = box.clientHeight * 0.8;
  const top = {
    up: box.scrollTop - step,
    down: box.scrollTop + step,
    top: 0,
    bottom: box.scrollHeight,
  }[value];
  if (top === undefined) return fail("bad-scroll", ["up", "down", "top", "bottom"]);
  const before = box.scrollTop;
  box.scrollTo({ top, behavior: "instant" });
  // No frames are drawn in a tab that is not on screen, and scroll events wait for one.
  if (doc.hidden) (box === page ? doc : box).dispatchEvent(new Event("scroll"));
  return { ok: true, edge: Math.abs(box.scrollTop - before) < 1 };
}
