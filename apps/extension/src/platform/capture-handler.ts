// Lets the reader drag out an area of the page. It draws and reports a
// rectangle; the picture itself is taken by the panel.
import { listenForPort, type Port } from "./port-listener";

export const CAPTURE_PORT = "sidesloth-capture";
/** Shown over the page, in the panel's language. */
export type CaptureTexts = { hint: string; whole: string; cancel: string };
/** In CSS pixels of the viewport. */
export type Area = {
  x: number;
  y: number;
  width: number;
  height: number;
  viewport: [number, number];
};

/** A shorter drag is a click that slipped. */
const MIN_SIDE = 8;
const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; }
.shade { position: fixed; inset: 0; overflow: hidden; cursor: crosshair; touch-action: none; user-select: none; background: rgb(24 24 23 / 42%); font: 13px/1.5 system-ui, sans-serif; }
.shade.drag { background: none; }
.area { position: absolute; border: 1.5px solid #fff; box-shadow: 0 0 0 9999px rgb(24 24 23 / 42%); }
.area span { position: absolute; right: 6px; bottom: 6px; padding: 1px 7px; border-radius: 5px; background: #222221; color: #fafaf8; font-size: 11.5px; white-space: nowrap; }
.bar { position: absolute; top: 16px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 4px; max-width: calc(100% - 16px); padding: 5px 5px 5px 14px; border-radius: 11px; background: #222221; color: #fafaf8; white-space: nowrap; cursor: default; }
.drag .bar { visibility: hidden; }
button { border: 0; border-radius: 7px; padding: 4px 10px; background: #383836; color: inherit; font: inherit; cursor: pointer; }
button:hover { background: #45443f; }
button:focus-visible { outline: 2px solid #fafaf8; }
kbd { margin-left: 5px; color: #bdbcb7; font: inherit; font-size: 11.5px; }
[hidden] { display: none; }`;

const element = (tag: string, className: string, ...children: (Node | string)[]) => {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
};

function select(port: Port, texts: CaptureTexts) {
  const host = document.createElement("div");
  // The top layer, above anything the page has opened itself.
  host.popover = "manual";
  host.style.cssText =
    "all: initial; display: block; position: fixed; inset: 0; width: 0; height: 0;";
  const size = element("span", "");
  const box = element("div", "area", size);
  const whole = element("button", "", texts.whole, element("kbd", "", "Enter"));
  const cancel = element("button", "", texts.cancel, element("kbd", "", "Esc"));
  const bar = element("div", "bar", texts.hint, whole, cancel);
  const shade = element("div", "shade", box, bar);
  box.hidden = true;
  const style = document.createElement("style");
  style.textContent = STYLE;
  host.attachShadow({ mode: "closed" }).append(style, shade);

  let from: { x: number; y: number } | null = null;
  let area: Omit<Area, "viewport"> | null = null;
  const listening = new AbortController();

  function close() {
    listening.abort();
    host.remove();
  }
  /** Two frames: the first one may still be painted with the shade in it. */
  function finish(chosen: Omit<Area, "viewport"> | null) {
    close();
    if (!chosen) return port.postMessage(null);
    const viewport: Area["viewport"] = [innerWidth, innerHeight];
    requestAnimationFrame(() =>
      requestAnimationFrame(() => port.postMessage({ ...chosen, viewport } satisfies Area)),
    );
  }
  const all = () => finish({ x: 0, y: 0, width: innerWidth, height: innerHeight });

  /** Only what the reader does counts: a page's own script cannot pick an area for them. */
  function on<K extends keyof WindowEventMap>(
    target: EventTarget,
    type: K,
    run: (event: WindowEventMap[K]) => void,
  ) {
    const handle = (event: Event) => {
      if (event.isTrusted) run(event as WindowEventMap[K]);
    };
    target.addEventListener(type, handle, { capture: true, signal: listening.signal });
  }
  const at = (event: PointerEvent) => ({
    x: Math.min(innerWidth, Math.max(0, event.clientX)),
    y: Math.min(innerHeight, Math.max(0, event.clientY)),
  });
  const reset = () => {
    from = area = null;
    box.hidden = true;
    shade.classList.remove("drag");
  };
  on(shade, "pointerdown", (event) => {
    if (event.button || bar.contains(event.target as Node)) return;
    from = at(event);
    shade.setPointerCapture(event.pointerId);
  });
  on(shade, "pointermove", (event) => {
    if (!from) return;
    const to = at(event);
    area = {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(from.x - to.x),
      height: Math.abs(from.y - to.y),
    };
    shade.classList.add("drag");
    box.hidden = false;
    box.style.cssText = `left:${area.x}px;top:${area.y}px;width:${area.width}px;height:${area.height}px`;
    size.textContent = `${Math.round(area.width)} × ${Math.round(area.height)}`;
  });
  on(shade, "pointerup", () => {
    if (area && area.width >= MIN_SIDE && area.height >= MIN_SIDE) finish(area);
    else reset();
  });
  on(shade, "pointercancel", reset);
  on(whole, "click", all);
  on(cancel, "click", () => finish(null));
  on(window, "keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Enter") all();
    else finish(null);
  });

  document.documentElement.append(host);
  host.showPopover();
  return { all, close };
}

/** The panel sends its texts to start, then "whole" when Enter is pressed over there. */
export function listenForCapture() {
  listenForPort("sidesloth.capture", CAPTURE_PORT, (port) => {
    let open: ReturnType<typeof select> | undefined;
    port.onMessage.addListener((message: CaptureTexts | "whole") => {
      if (message === "whole") open?.all();
      else open ??= select(port, message);
    });
    port.onDisconnect.addListener(() => open?.close());
  });
}
