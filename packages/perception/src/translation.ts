import { BLOCK_SELECTOR, BLOCKS, collapse, SKIPPED_SELECTOR } from "./blocks";
import { isTranslationHost, markTranslationHost } from "./translation-host";
import { createSlicer } from "./yield";

export { isTranslationHost, markTranslationHost };
export type TranslationUnit = { text: string; show(translated: string): void; current(): boolean };

const blocks = `${BLOCK_SELECTOR},caption`;
const skip = `${SKIPPED_SELECTOR},pre,form,fieldset,label,nav,menu,summary,details:not([open]),
  [hidden],[inert],[aria-hidden="true" i],[contenteditable]:not([contenteditable="false" i]),
  [translate="no" i],.notranslate,.katex,.MathJax,mjx-container,[role=math],
  .sr-only,.visually-hidden,.screen-reader-text,
  [role=navigation],[role=menu],[role=menubar],[role=menuitem],[role=toolbar],[role=tab],
  [role=button],[role=textbox],[role=searchbox],[role=combobox],[role=listbox],
  [role=checkbox],[role=radio],[role=switch],[role=slider],[role=spinbutton]`;
const code = "code,kbd,samp";
const isBlock = (el: Element) => BLOCKS.has(el.localName) || el.localName === "caption";
function rendered(el: Element, inline = false) {
  if (
    !el.checkVisibility({
      checkVisibilityCSS: true,
      checkOpacity: true,
      visibilityProperty: true,
      opacityProperty: true,
    })
  )
    return false;
  // checkVisibility does not see clipping. Inline text laid out independently
  // of an intersecting paragraph cannot inherit its parent's viewport gate.
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (
    !style ||
    (style.clip && style.clip !== "auto") ||
    (style.clipPath && style.clipPath !== "none")
  )
    return false;
  if (inline && (style.position === "absolute" || style.position === "fixed")) return false;
  if (
    style.overflowX === "hidden" ||
    style.overflowX === "clip" ||
    style.overflowY === "hidden" ||
    style.overflowY === "clip"
  ) {
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return false;
  }
  return style;
}

type Source = {
  text: string;
  values: string[];
  key: Node;
  parent: Element;
  first: Node;
  last: Node;
  partial: boolean;
};

// The article itself can intersect for the whole scroll. Its opening and
// closing prose must not share that gate with all the blocks between them.
function inView(block: Element, { parent, first, last, partial }: Source, view: Window) {
  if (!partial) return true;
  if (!block.contains(first) || !block.contains(last)) return false;
  const range = block.ownerDocument.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  const box = range.getBoundingClientRect();
  let top = Math.max(0, box.top);
  let left = Math.max(0, box.left);
  let bottom = Math.min(view.innerHeight, box.bottom);
  let right = Math.min(view.innerWidth, box.right);
  // A visible grid can still have entire columns outside its scrollport.
  for (let el: Element | null = parent; el; el = el.parentElement) {
    const bounds = el.getBoundingClientRect();
    top = Math.max(top, bounds.top);
    left = Math.max(left, bounds.left);
    bottom = Math.min(bottom, bounds.bottom);
    right = Math.min(right, bounds.right);
    if (bottom <= top || right <= left) return false;
    if (el === block) break;
  }
  return true;
}

// Only direct inline runs belong to this block. A nested list, paragraph or
// cell has its own intersection and must not be read through its parent.
function readBlock(block: Element): Source[] {
  const maxNodes = 512;
  // Allow one host per original node in the quick check. Count only originals below.
  // Named fields can shadow methods such as closest on a form itself.
  if (
    block.localName === "form" ||
    block.childNodes.length > 2 * maxNodes ||
    block.closest(`${skip},${code},a`)
  )
    return [];
  const style = rendered(block);
  if (!style) return [];
  const sources: Source[] = [];
  let values: string[] = [];
  let plain = "";
  let text = "";
  const protect = (value: string) => `{{${values.push(value) - 1}}}`;
  const flush = () => {
    // Escape after joining adjacent text nodes: a literal token may be split
    // by markup. Protect stray braces too, so they can't combine with a token.
    text += plain.replace(/\{\{\d+\}\}|[{}]/g, protect);
    plain = "";
  };
  let first: Node | undefined;
  let last: Node | undefined;
  let lineBreak = false;
  let split = false;
  const finish = (parent: Element, end = false) => {
    if (!end) split = true;
    flush();
    text = collapse(text);
    if (first && last && /\p{L}/u.test(text) && !/^https?:\/\/\S+$/i.test(text)) {
      const key = end ? parent : last;
      sources.push({ text, values, parent, first, last, key, partial: split });
    }
    first = last = undefined;
    lineBreak = false;
    text = "";
    values = [];
  };

  // Share the revalidation budget across visual blocks, including CSS-only
  // columns that aren't independent IntersectionObserver targets.
  let remaining = maxNodes;
  function runs(parent: Element, display: string, depth: number): boolean {
    const columns = /flex|grid/.test(display);
    function visit(node: Node, anchor: Node, level: number, literal: boolean): boolean {
      if (node.nodeType === 1 && isTranslationHost(node as Element)) return true;
      if (--remaining < 0 || level > 32) return false;
      const direct = anchor === node;
      if (node.nodeType === 3) {
        // Bare text would need a wrapper to avoid creating another flex/grid item.
        if (columns && direct) return true;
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
      if (isBlock(el)) {
        if (!direct) return false;
        finish(parent);
        return true;
      }
      if (el.matches(skip)) return true;
      const css = rendered(el, true);
      if (!css) return true;
      if (el.localName === "br") {
        if (direct && lineBreak) finish(parent);
        else plain += " ";
        lineBreak = direct;
        return true;
      }
      if (
        direct &&
        (columns || /^(block|(?:inline-)?(?:flex|grid)|flow-root|list-item)$/.test(css.display))
      ) {
        finish(parent);
        if (el.matches(`a,${code},[role=link],[tabindex]`)) return true;
        return runs(el, css.display, level + 1);
      }
      const inlineCode = !literal && el.matches(code);
      if (inlineCode) flush();
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (!visit(child, anchor, level + 1, literal || inlineCode)) return false;
      }
      if (inlineCode && plain) {
        text += protect(plain);
        plain = "";
      }
      return true;
    }
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (!visit(node, node, depth, false)) return false;
    }
    finish(parent, true);
    return true;
  }
  return runs(block, style.display, 0) ? sources : [];
}

function matches(a: Source, b: Source | undefined) {
  return (
    a.text === b?.text &&
    a.values.length === b.values.length &&
    a.values.every((v, i) => v === b.values[i])
  );
}

function linear(channel: string) {
  const s = Number(channel) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

// Only opaque sRGB backgrounds have a known contrast. Cache transparent
// ancestors for this read phase, never across page theme changes.
function translationColor(el: Element, colors: Map<Element, string>, depth = 0): string {
  if (depth > 32) return "inherit";
  const cached = colors.get(el);
  if (cached) return cached;
  const css = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (!css || (css.backgroundImage && css.backgroundImage !== "none")) return "inherit";
  const bg = css.backgroundColor;
  let color = "inherit";
  if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") {
    color = el.parentElement
      ? translationColor(el.parentElement, colors, depth + 1)
      : "light-dark(#0f766e, #5eead4)";
  } else {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(bg);
    if (rgb?.[1] && rgb[2] && rgb[3]) {
      const y = 0.2126 * linear(rgb[1]) + 0.7152 * linear(rgb[2]) + 0.0722 * linear(rgb[3]);
      // Background luminance limits for 4.5:1 against these two teals.
      if (y >= 0.814) color = "#0f766e";
      if (y <= 0.107) color = "#5eead4";
    }
  }
  colors.set(el, color);
  return color;
}

function placement({ parent, first, last, text }: Source, colors: Map<Element, string>) {
  // Descend into a single label, but keep the translated text outside any
  // inline link/emphasis and before controls following the last text node.
  const label =
    first.nodeType === 1 &&
    first.contains(last) &&
    (first as Element).matches("span:not([tabindex],[role=link])");
  const target = label ? (first as Element) : parent;
  let after = last;
  while (after.parentElement && after.parentElement !== target) after = after.parentElement;
  const inline =
    label &&
    parent.matches("div,section,aside,span") &&
    text.length <= 24 &&
    text.split(" ").length <= 4;
  return { target, after, inline, color: translationColor(target, colors) };
}

type Entry = {
  source: Source;
  unit: TranslationUnit;
  answer?: string;
  host?: HTMLElement;
};

/** Viewport discovery and all writes are asynchronous. visible() is a cached
 * snapshot; current() rechecks the live document even before observers run. */
export function observeTranslation(doc: Document, onChange: () => void) {
  const view = doc.defaultView;
  if (!view) throw new Error("Translation requires a live document");
  // The final run is keyed by its container, earlier runs by their last
  // contributing node. Moving the insertion point doesn't renumber them.
  const entries = new WeakMap<Element, Map<Node, Entry>>();
  const viewport = new Set<Element>();
  const dirty = new Set<Element>();
  const queued = new Set<Element>();
  const hosts = new Set<HTMLElement>();
  const partial = new Set<Element>();
  const scroll = () => {
    if (partial.size) schedule();
  };
  doc.addEventListener("scroll", scroll, { capture: true, passive: true });
  let stopped = false;
  let frame = 0;
  const live = (el: Element) => !stopped && doc.contains(el) && doc.designMode !== "on";
  const schedule = () => {
    if (!frame && !stopped) frame = view.requestAnimationFrame(refresh);
  };

  function create(block: Element, source: Source): Entry {
    const owned = () => live(block) && entries.get(block)?.get(source.key) === entry;
    const entry: Entry = {
      source,
      unit: {
        text: source.text,
        current() {
          if (!owned()) return false;
          const now = readBlock(block).find((run) => run.key === source.key);
          if (matches(source, now)) return true;
          // CSS can hide part of a sentence without a new intersection or an
          // observed mutation. Don't keep applying for a slot for stale text.
          dirty.add(block);
          schedule();
          return false;
        },
        show(translated) {
          if (!owned() || entry.answer || !translated.trim()) return;
          entry.answer = translated.replace(
            /\{\{(\d+)\}\}/g,
            (token, id) => entry.source.values[Number(id)] ?? token,
          );
          queued.add(block);
          schedule();
        },
      },
    };
    return entry;
  }

  function remove(entry: Entry) {
    if (entry.host) {
      hosts.delete(entry.host);
      entry.host.remove();
    }
  }

  function display(entry: Entry, { target, after, inline, color }: ReturnType<typeof placement>) {
    if (!entry.answer) return;
    if (!entry.host) {
      const host = doc.createElement("span");
      markTranslationHost(host);
      host.setAttribute("data-sidesloth-translation", "");
      host.attachShadow({ mode: "closed" }).textContent = entry.answer;
      hosts.add(host);
      entry.host = host;
    }
    const host = entry.host;
    const layout = inline ? "margin-inline-start: .5em" : "display: block";
    const style = `all: unset !important; ${layout} !important; color: ${color} !important; white-space: normal !important; overflow-wrap: anywhere !important`;
    if (host.getAttribute("style") !== style) host.setAttribute("style", style);
    if (after.nextSibling !== host) target.insertBefore(host, after.nextSibling);
  }

  function refresh() {
    frame = 0;
    if (stopped) return;
    const writes: (() => void)[] = [];
    const colors = new Map<Element, string>();
    for (const block of queued) dirty.add(block);
    queued.clear();
    const start = performance.now();
    for (const block of dirty) {
      dirty.delete(block);
      const previous = entries.get(block);
      const sources = live(block) ? readBlock(block) : [];
      const next = new Map<Node, Entry>();
      partial.delete(block);
      for (const source of sources) {
        const old = previous?.get(source.key);
        const entry = old && matches(old.source, source) ? old : create(block, source);
        entry.source = source;
        next.set(source.key, entry);
        if (entry.answer) {
          const position = placement(source, colors);
          writes.push(() => display(entry, position));
        } else if (source.partial && viewport.has(block)) partial.add(block);
      }
      previous?.forEach((entry, boundary) => {
        if (next.get(boundary) !== entry && entry.host) writes.push(() => remove(entry));
      });
      if (next.size) entries.set(block, next);
      else entries.delete(block);
      if (performance.now() - start >= 4) break;
    }
    // All layout reads precede the first DOM write; no yield between checking
    // a source and attaching its translation.
    for (const write of writes) write();
    if (dirty.size) schedule();
    onChange();
  }

  const intersections = new view.IntersectionObserver((changes) => {
    if (stopped) return;
    for (const change of changes) {
      const el = change.target;
      if (change.isIntersecting && doc.contains(el)) {
        viewport.add(el);
        dirty.add(el);
      } else {
        partial.delete(el);
        if (!viewport.delete(el)) continue;
      }
      schedule();
    }
  });

  // NodeIterator tolerates removal of its cursor while yielded. Observe
  // structural candidates only; no text or style reads in this walk.
  const roots = new Set<Node>();
  let scanning = false;
  async function scan() {
    if (scanning) return;
    scanning = true;
    const slice = createSlicer();
    let count = 0;
    for (const root of roots) {
      roots.delete(root);
      const nodes = doc.createNodeIterator(root, 1);
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (++count % 64 === 0) await slice();
        if (stopped) return;
        const el = node as Element;
        if (!isBlock(el) || isTranslationHost(el)) continue;
        if (doc.contains(el)) {
          intersections.observe(el);
          // Reparenting can change eligibility without changing the box.
          if (viewport.has(el)) {
            dirty.add(el);
            schedule();
          }
        } else {
          intersections.unobserve(el);
          if (viewport.delete(el)) schedule();
          dirty.delete(el);
          partial.delete(el);
          queued.delete(el);
          entries.get(el)?.forEach(remove);
          entries.delete(el);
        }
      }
    }
    scanning = false;
  }

  const changes = new view.MutationObserver((records) => {
    if (stopped) return;
    for (const record of records) {
      if (record.type === "childList") {
        let external = false;
        for (const list of [record.addedNodes, record.removedNodes]) {
          for (const node of list) {
            if (node.nodeType === 1 && isTranslationHost(node as Element)) continue;
            external = true;
            if (node.nodeType === 1) roots.add(node);
          }
        }
        if (!external) continue;
      }
      const target =
        record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement;
      if (target && isTranslationHost(target)) continue;
      const block = target && view.Element.prototype.closest.call(target, blocks);
      if (block && viewport.has(block)) dirty.add(block);
      if (record.type === "attributes" && target) {
        for (const el of viewport) if (view.Node.prototype.contains.call(target, el)) dirty.add(el);
      }
    }
    if (roots.size) void scan();
    if (dirty.size) schedule();
  });
  changes.observe(doc, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: [
      "hidden",
      "aria-hidden",
      "inert",
      "contenteditable",
      "open",
      "role",
      "translate",
      "class",
      "style",
    ],
  });
  roots.add(doc.body ?? doc);
  void scan();

  return {
    visible(): readonly TranslationUnit[] {
      const out: TranslationUnit[] = [];
      for (const block of viewport) {
        if (dirty.has(block)) continue;
        for (const entry of entries.get(block)?.values() ?? [])
          if (!entry.answer && inView(block, entry.source, view)) out.push(entry.unit);
      }
      return out;
    },
    dispose() {
      stopped = true;
      changes.disconnect();
      doc.removeEventListener("scroll", scroll, true);
      partial.clear();
      intersections.disconnect();
      if (frame) view.cancelAnimationFrame(frame);
      roots.clear();
      viewport.clear();
      dirty.clear();
      queued.clear();
      for (const host of hosts) host.remove();
      hosts.clear();
    },
  };
}
