import { isTranslationHost, markTranslationHost } from "./translation-host";
import {
  blocks,
  bounds,
  closest,
  controls,
  documentOf,
  form,
  intersects,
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

function placement(source: Source, colors: Map<Element, string>, view: Window) {
  const { parent, first, last, text } = source;
  const css = view.getComputedStyle(parent);
  const outer = parentOf(parent);
  const external =
    outer &&
    is(parent, "p") &&
    Number(css.webkitLineClamp) > 0 &&
    /clip|hidden/.test(css.overflowY) &&
    closest(outer, links) &&
    view.getComputedStyle(outer).flexDirection === "column";
  let target = parent;
  let after: Node = last;
  // Walk up from the last word to the deepest span containing the entire run.
  // A sentence ending in a link or emphasis keeps its translation outside it.
  while (after.parentElement && after.parentElement !== parent) {
    const wrapper = after.parentElement;
    if (wrapper.matches("span:not([tabindex],[role=link])") && wrapper.contains(first)) {
      target = wrapper;
      break;
    }
    after = wrapper;
  }
  if (external) {
    target = outer;
    after = parent;
  }
  const control = closest(parent, `${controls},${links}`);
  const compact = is(parent, `span,${controls},${links}`) || css.display.includes("flex");
  const short =
    !source.multiline &&
    text.length <= 24 &&
    text.split(" ").length <= 4 &&
    css.display !== "contents";
  const mode = external
    ? "external"
    : compact || (!source.split && (short || css.display.startsWith("inline")))
      ? "inline"
      : "block";
  const style = external ? css : view.getComputedStyle(target);
  const font = external
    ? `font-size:${style.fontSize}!important;font-weight:${style.fontWeight}!important;`
    : "";
  const height = style.lineHeight === "0px" ? "normal" : external ? style.lineHeight : "inherit";
  return {
    target,
    after,
    mode,
    control,
    compact,
    hidden: !!(control || source.region || is(parent, "span")),
    font: `${font}line-height:${height}!important;`,
    color: translationColor(external ? parent : target, colors),
  };
}

type Position = ReturnType<typeof placement>;

type Entry = {
  source: Source;
  unit: TranslationUnit;
  answer?: string;
  host?: HTMLElement;
  content?: HTMLSpanElement;
  alternate?: boolean;
  layout?: string;
  hiddenAt?: string;
};

/** Viewport discovery and all writes are asynchronous. visible() is a cached
 * snapshot; current() rechecks the live document even before observers run. */
export function observeTranslation(doc: Document, onChange: () => void, language = "") {
  if (!doc.defaultView) throw new Error("Translation requires a live document");
  const view = doc.defaultView;
  // Chromium updates every live range on each DOM edit, even before GC of
  // unreachable ranges. Share one for synchronous measurements in this run.
  const range = doc.createRange();
  function originalBox(source: Source) {
    range.setStartBefore(source.first);
    range.setEndAfter(source.last);
    return range.getBoundingClientRect();
  }
  function inView(source: Source) {
    return (
      !source.partial ||
      intersects(originalBox(source), parentOf(source.first) ?? source.parent, view)
    );
  }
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
            return inView(now) && !(now.region && waiting.has(now.region));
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
    checks.delete(entry);
    if (entry.host) {
      hosts.delete(entry.host);
      entry.host.remove();
    }
  }

  // Inspect new compact translations on the next frame, before any new writes.
  const checks = new Map<Entry, (writes: (() => void)[]) => void>();
  const resize = () => {
    for (const block of viewport) if (entries.has(block)) dirty.add(block);
    if (dirty.size) schedule();
  };
  view.addEventListener("resize", resize);

  function arrange(block: Element, entry: Entry, pos: Position, writes: (() => void)[]) {
    if (!pos.compact) {
      writes.push(() => display(entry, pos));
      return;
    }
    const source = entry.source;
    const parent = source.parent;
    if (entry.alternate && pos.target !== parent) {
      let after = pos.after;
      while (after.parentElement && after.parentElement !== parent) after = after.parentElement;
      pos.target = parent;
      pos.after = after;
    }
    if (
      entry.host?.isConnected &&
      pos.after.nextSibling === entry.host &&
      entry.layout === pos.mode
    ) {
      writes.push(() => display(entry, pos));
      return;
    }
    const before = bounds(parent);
    const size = [before.width, before.height, view.innerWidth].join(":");
    if (entry.hiddenAt === size) return;
    const original = originalBox(source);
    const pageWidth = doc.documentElement.scrollWidth;
    const neighbors = [source.first.previousSibling, source.last.nextSibling].filter(
      (node): node is Element =>
        !!node &&
        node.nodeType === 1 &&
        is(node as Element, controls) &&
        bounds(node as Element).width > 0,
    );
    writes.push(() => {
      display(entry, pos);
      checks.set(entry, (pending) => {
        if (!entry.content || !entry.host?.isConnected || !live(block) || dirty.has(block)) return;
        range.selectNodeContents(entry.content);
        const ink = range.getBoundingClientRect();
        const now = originalBox(source);
        let clipped = false;
        for (let el: Element | null = pos.target; el; el = parentOf(el)) {
          const css = view.getComputedStyle(el);
          const box = bounds(el);
          if (
            (/hidden|clip/.test(css.overflowX) &&
              (ink.left < box.left - 1 ||
                ink.right > box.right + 1 ||
                now.left >= box.right ||
                now.right <= box.left)) ||
            (/hidden|clip/.test(css.overflowY) &&
              (ink.top < box.top - 1 ||
                ink.bottom > box.bottom + 1 ||
                now.top >= box.bottom ||
                now.bottom <= box.top))
          ) {
            clipped = true;
            break;
          }
          if (el === parent) break;
        }
        if (clipped && !entry.alternate && pos.control && pos.target !== parent) {
          entry.alternate = true;
          dirty.add(block);
          return;
        }
        if (
          clipped ||
          (original.width && !now.width) ||
          doc.documentElement.scrollWidth > Math.max(pageWidth, view.innerWidth) ||
          neighbors.some((el) => {
            const b = bounds(el);
            return (
              !b.width ||
              (ink.left < b.right && ink.right > b.left && ink.top < b.bottom && ink.bottom > b.top)
            );
          })
        ) {
          entry.hiddenAt = size;
          pending.push(() => entry.host?.remove());
        }
      });
      schedule();
    });
  }
  function display(entry: Entry, pos: Position) {
    if (!entry.answer) return;
    const { target, after, mode, hidden, color, font } = pos;
    if (!entry.host || !entry.content) {
      const host = doc.createElement("span");
      markTranslationHost(host);
      host.setAttribute("data-sidesloth-translation", "");
      const root = host.attachShadow({ mode: "closed" });
      const content = doc.createElement("span");
      content.lang = language;
      content.dir = "auto";
      if (/^zh(?:-CN|-Hans)?$/i.test(language))
        content.style.fontFamily = '"PingFang SC", "Microsoft YaHei", sans-serif';
      content.textContent = entry.answer;
      root.append(content);
      hosts.add(host);
      entry.host = host;
      entry.content = content;
    }
    const { host, content } = entry;
    if (entry.layout !== mode) {
      entry.layout = mode;
      content.style.display = mode === "inline" ? "inline" : "inline-block";
      content.style.margin = mode === "inline" ? "0" : "8px 0";
      const root = content.getRootNode() as ShadowRoot;
      if (mode === "external") root.replaceChildren(content);
      else root.replaceChildren(mode === "inline" ? "  " : doc.createElement("br"), content);
    }
    if (hidden) host.setAttribute("aria-hidden", "true");
    else host.removeAttribute("aria-hidden");
    const layout = mode === "external" ? "display:block!important;" : "min-width:0!important;";
    const style = `all:unset!important;${layout}${font}color:${color}!important;white-space:${pos.compact ? "inherit" : "normal"}!important;overflow-wrap:anywhere!important;${hidden ? "pointer-events:none!important;" : ""}`;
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
    for (const [entry, check] of checks) {
      checks.delete(entry);
      check(writes);
      if (performance.now() - start >= 4) break;
    }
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
          const position = placement(source, colors, view);
          arrange(block, entry, position, writes);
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
    if (dirty.size || checks.size) schedule();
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
        const candidate = isBlock(el);
        if (!candidate && !viewport.has(el) && !entries.has(el) && !waiting.has(el)) continue;
        const connected = doc.contains(el);
        if (!connected && waiting.has(el)) {
          clearTimeout(waiting.get(el));
          waiting.delete(el);
        }
        if (connected && candidate) {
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
    const owners = new Set<Element>();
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
      if (block && viewport.has(block)) {
        dirty.add(block);
        owners.add(block);
      }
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
    // A sibling can turn a stand-alone link into part of a sentence without
    // moving the link or triggering a new intersection. Reconcile both owners.
    if (owners.size) {
      for (const el of viewport) {
        if (!is(el, links) || dirty.has(el)) continue;
        const parent = parentOf(el);
        const owner = parent && closest(parent, blocks);
        if (owner && owners.has(owner)) dirty.add(el);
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
            inView(entry.source)
          )
            out.push(entry.unit);
      }
      return out;
    },
    dispose() {
      stopped = true;
      changes.disconnect();
      doc.removeEventListener("scroll", scroll, true);
      view.removeEventListener("resize", resize);
      checks.clear();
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
