import { isTranslationHost, markTranslationHost } from "./translation-host";
import {
  blocks,
  closest,
  documentOf,
  form,
  inView,
  is,
  isBlock,
  links,
  parentOf,
  readBlock,
  type Source,
} from "./translation-source";
import { createSlicer } from "./yield";

export { isTranslationHost, markTranslationHost };
export type TranslationUnit = {
  text: string;
  allowUnchanged: boolean;
  show(translated: string): void;
  current(): boolean;
};

function matches(a: Source, b: Source | undefined) {
  return (
    a.text === b?.text &&
    a.allowUnchanged === b.allowUnchanged &&
    a.region === b.region &&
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
  const css = documentOf(el).defaultView?.getComputedStyle(el);
  if (!css || (css.backgroundImage && css.backgroundImage !== "none")) return "inherit";
  const bg = css.backgroundColor;
  let color = "inherit";
  if (bg === "rgba(0, 0, 0, 0)" || bg === "transparent") {
    const parent = parentOf(el);
    color = parent ? translationColor(parent, colors, depth + 1) : "light-dark(#0f766e, #5eead4)";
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
    is(parent, "div,section,aside,span") &&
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
  if (!doc.defaultView) throw new Error("Translation requires a live document");
  const view = doc.defaultView;
  // Keys identify runs within their observed block.
  const entries = new WeakMap<Element, Map<Node, Entry>>();
  const viewport = new Set<Element>();
  const dirty = new Set<Element>();
  const queued = new Set<Element>();
  const hosts = new Set<HTMLElement>();
  const partial = new Set<Element>();
  const waiting = new Map<Element, ReturnType<typeof setTimeout>>();
  function settle(region: Element) {
    clearTimeout(waiting.get(region));
    waiting.set(
      region,
      setTimeout(() => {
        waiting.delete(region);
        schedule();
      }, 300),
    );
  }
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
        allowUnchanged: source.allowUnchanged,
        current() {
          if (!owned()) return false;
          const now = readBlock(block).find((run) => run.key === source.key);
          if (now && matches(source, now))
            return inView(block, now, view) && !(now.region && waiting.has(now.region));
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
    if (after.nextSibling !== host)
      view.Node.prototype.insertBefore.call(target, host, after.nextSibling);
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
        if (entry !== old && source.region) settle(source.region);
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
        if (isTranslationHost(el)) continue;
        if (!doc.contains(el) && waiting.has(el)) {
          clearTimeout(waiting.get(el));
          waiting.delete(el);
        }
        if (!isBlock(el) && !viewport.has(el) && !entries.has(el)) continue;
        if (doc.contains(el) && isBlock(el)) {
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
            if (form(node) || node.nodeType === 1) roots.add(node);
          }
        }
        if (!external) continue;
      }
      const target =
        form(record.target) || record.target.nodeType === 1
          ? (record.target as Element)
          : parentOf(record.target);
      if (!target || isTranslationHost(target)) continue;
      const block = closest(target, blocks);
      if (block && viewport.has(block)) dirty.add(block);
      const roleChange = record.attributeName === "role" || record.attributeName === "aria-live";
      if ((block && is(block, links)) || roleChange) {
        const parent = parentOf(block ?? target);
        const owner = parent && closest(parent, blocks);
        if (owner && viewport.has(owner)) dirty.add(owner);
      }
      if (roleChange) roots.add(target);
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
      "aria-live",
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
          if (
            !entry.answer &&
            !(entry.source.region && waiting.has(entry.source.region)) &&
            inView(block, entry.source, view)
          )
            out.push(entry.unit);
      }
      return out;
    },
    dispose() {
      stopped = true;
      changes.disconnect();
      doc.removeEventListener("scroll", scroll, true);
      partial.clear();
      for (const timer of waiting.values()) clearTimeout(timer);
      waiting.clear();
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
