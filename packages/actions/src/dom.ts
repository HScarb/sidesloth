// The page as the reader sees it: shadow roots, slots and same-origin frames
// are part of one tree. Frames have their own constructors, so elements are
// told apart by tag name and never with instanceof.

/** Set once by the injected script: content scripts can also see closed shadow roots. */
let shadowOf = (element: Element): ShadowRoot | null => element.shadowRoot;
export function useShadowRoots(find: (element: Element) => ShadowRoot | null) {
  shadowOf = find;
}

export const isElement = (node: Node | null | undefined): node is Element => node?.nodeType === 1;
export const isText = (node: Node): node is Text => node.nodeType === 3;
/** A form's field can be called tagName, so the local name is read from the prototype. */
export const tagOf = (element: Element) => element.localName.toLowerCase();
const isTag =
  <T extends Element>(...tags: string[]) =>
  (element: Element | null | undefined): element is T =>
    !!element && tags.includes(tagOf(element));
export const isInput = isTag<HTMLInputElement>("input");
export const isSelect = isTag<HTMLSelectElement>("select");
export const isTextarea = isTag<HTMLTextAreaElement>("textarea");
export const isLabel = isTag<HTMLLabelElement>("label");
const isSlot = isTag<HTMLSlotElement>("slot");
const isFrame = isTag<HTMLIFrameElement>("iframe", "frame");

export const collapse = (text: string) => text.replace(/[\s\u200b\u00ad]+/g, " ").trim();
export const cut = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}…` : text;

/** The document in a frame: null when it is another site's, undefined when this is no frame. */
export function frameDocument(element: Element): Document | null | undefined {
  if (!isFrame(element)) return undefined;
  try {
    return element.contentDocument;
  } catch {
    return null;
  }
}

export function childrenOf(element: Element): Iterable<Node> {
  const shadow = shadowOf(element);
  if (shadow) return shadow.childNodes;
  if (isSlot(element)) {
    const assigned = element.assignedNodes({ flatten: true });
    if (assigned.length) return assigned;
  }
  return element.childNodes;
}

/** Upwards in the same tree, out of shadow roots and frames. */
export function parentOf(node: Node): Element | null {
  if (isElement(node) && node.assignedSlot) return node.assignedSlot;
  const parent = node.parentNode;
  if (!parent) return null;
  if (isElement(parent)) return parent;
  if ("host" in parent) return (parent as ShadowRoot).host;
  try {
    return (parent as Document).defaultView?.frameElement ?? null;
  } catch {
    return null;
  }
}

export function closest(element: Element | null, test: (element: Element) => boolean) {
  for (let at = element; at; at = parentOf(at)) if (test(at)) return at;
  return null;
}
export const closestTo = (element: Element | null, selector: string) =>
  closest(element, (at) => at.matches(selector));

export const contains = (outer: Element, inner: Element) =>
  closest(inner, (at) => at === outer) !== null;

export const styleOf = (element: Element) =>
  (element.ownerDocument.defaultView ?? window).getComputedStyle(element);

/** Detached elements, and those of a frame that has since loaded another page. */
export const isAlive = (element: Element) =>
  element.isConnected && element.ownerDocument.defaultView !== null;

type Check = { visibility?: boolean; opacity?: boolean };
/** display: contents has no box of its own, but what is in it is shown. */
export const isRendered = (element: Element, { visibility = false, opacity = false }: Check = {}) =>
  Element.prototype.checkVisibility.call(element, {
    visibilityProperty: visibility,
    opacityProperty: opacity,
    // What Chrome called them before 121. Without these it would let hidden text through.
    checkVisibilityCSS: visibility,
    checkOpacity: opacity,
  }) || styleOf(element).display === "contents";

/** An element's box in the top window's coordinates. */
export function boxOf(element: Element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  let x = left;
  let y = top;
  for (let doc = element.ownerDocument; ; ) {
    const frame = frameOf(doc);
    if (!frame) break;
    const outer = frame.getBoundingClientRect();
    x += outer.left + frame.clientLeft;
    y += outer.top + frame.clientTop;
    doc = frame.ownerDocument;
  }
  return { left: x, top: y, width, height, right: x + width, bottom: y + height };
}

/** Left of or above the page, where no scrolling leads: hidden there, or not in place yet. */
export const isAway = ({ right, bottom }: { right: number; bottom: number }) =>
  right + scrollX < 0 || bottom + scrollY < 0;

function frameOf(doc: Document) {
  try {
    return doc.defaultView?.frameElement ?? null;
  } catch {
    return null;
  }
}

/** The innermost element at a point of the element's own window. */
export function hitAt(doc: Document, x: number, y: number): Element | null {
  let hit = doc.elementFromPoint(x, y);
  while (hit) {
    const inner = shadowOf(hit)?.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/** The document and every same-origin frame's in it. */
export function documentsIn(doc: Document): Document[] {
  const frames = [...doc.querySelectorAll("iframe, frame")].flatMap((frame) => {
    const inner = frameDocument(frame);
    return inner ? documentsIn(inner) : [];
  });
  return [doc, ...frames];
}
