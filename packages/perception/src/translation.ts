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
  return true;
}

type Source = { text: string; values: string[]; after: Node | null; before: Node | null };

// The article itself can intersect for the whole scroll. Its opening and
// closing prose must not share that gate with all the blocks between them.
function inView(block: Element, { after, before }: Source, view: Window) {
  if (!after && !before) return true;
  const box = block.getBoundingClientRect();
  if (
    box.top >= 0 &&
    box.bottom <= view.innerHeight &&
    box.left >= 0 &&
    box.right <= view.innerWidth
  )
    return true;
  if ((after && after.parentNode !== block) || (before && before.parentNode !== block))
    return false;
  const range = block.ownerDocument.createRange();
  range.selectNodeContents(block);
  if (after) range.setStartAfter(after);
  if (before) range.setEndBefore(before);
  const { top, bottom, left, right } = range.getBoundingClientRect();
  return bottom > 0 && top < view.innerHeight && right > 0 && left < view.innerWidth;
}

// Only direct inline runs belong to this block. A nested list, paragraph or
// cell has its own intersection and must not be read through its parent.
function readBlock(block: Element): Source[] {
  // Named fields can shadow methods such as closest on a form itself.
  if (
    block.localName === "form" ||
    block.childNodes.length > 512 ||
    block.closest(`${skip},${code},a`) ||
    !rendered(block)
  )
    return [];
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
  let after: Node | null = null;
  const finish = (before: Node | null) => {
    flush();
    text = collapse(text);
    if (/\p{L}/u.test(text) && !/^https?:\/\/\S+$/i.test(text))
      sources.push({ text, values, before, after });
    after = before;
    text = "";
    values = [];
  };

  // Revalidation has to be synchronous. Leave unusually deep/fragmented
  // structures alone rather than blocking a frame or reading a partial run.
  let remaining = 512;
  function visit(node: Node, depth: number, literal: boolean): boolean {
    if (--remaining < 0 || depth > 32) return false;
    if (node.nodeType === 3) {
      plain += node.nodeValue;
      return true;
    }
    if (node.nodeType !== 1) return true;
    const el = node as Element;
    if (isTranslationHost(el)) return true;
    if (isBlock(el)) {
      if (depth !== 0) return false;
      finish(el);
      return true;
    }
    if (el.matches(skip) || !rendered(el, true)) return true;
    if (el.localName === "br") plain += " ";
    const inlineCode = !literal && el.matches(code);
    if (inlineCode) flush();
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (!visit(child, depth + 1, literal || inlineCode)) return false;
    }
    if (inlineCode && plain) {
      text += protect(plain);
      plain = "";
    }
    return true;
  }
  for (let node = block.firstChild; node; node = node.nextSibling) {
    if (!visit(node, 0, false)) return [];
  }
  finish(null);
  return sources;
}

function matches(a: Source, b: Source | undefined) {
  return (
    a.text === b?.text &&
    a.values.length === b.values.length &&
    a.values.every((v, i) => v === b.values[i])
  );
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
  // A run ends at a child block or the end of its parent. Key by that
  // boundary so inserting/removing an earlier run doesn't shift identities.
  const entries = new WeakMap<Element, Map<Node | null, Entry>>();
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
    const owned = () => live(block) && entries.get(block)?.get(source.before) === entry;
    const entry: Entry = {
      source,
      unit: {
        text: source.text,
        current() {
          if (!owned()) return false;
          const now = readBlock(block).find((run) => run.before === source.before);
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

  function display(block: Element, entry: Entry) {
    if (!entry.answer) return;
    if (!entry.host) {
      const host = doc.createElement("span");
      markTranslationHost(host);
      host.setAttribute("data-sidesloth-translation", "");
      host.style.cssText =
        "display: block !important; font: inherit; color: inherit; overflow-wrap: anywhere";
      host.attachShadow({ mode: "closed" }).textContent = entry.answer;
      hosts.add(host);
      entry.host = host;
    }
    if (entry.host.parentNode !== block || entry.host.nextSibling !== entry.source.before) {
      block.insertBefore(entry.host, entry.source.before);
    }
  }

  function refresh() {
    frame = 0;
    if (stopped) return;
    const writes: (() => void)[] = [];
    for (const block of queued) dirty.add(block);
    queued.clear();
    const start = performance.now();
    for (const block of dirty) {
      dirty.delete(block);
      const previous = entries.get(block);
      const sources = live(block) ? readBlock(block) : [];
      const next = new Map<Node | null, Entry>();
      partial.delete(block);
      for (const source of sources) {
        const old = previous?.get(source.before);
        const entry = old && matches(old.source, source) ? old : create(block, source);
        entry.source = source;
        next.set(source.before, entry);
        if (entry.answer) writes.push(() => display(block, entry));
        else if ((source.after || source.before) && viewport.has(block)) partial.add(block);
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
