import { type XVideo, xRoute, xVideo } from "@sidesloth/adapters";
import { clock } from "@sidesloth/core/video";
import { type Browser, browser } from "wxt/browser";
import { msg, setMessages } from "../ui/i18n";
import { mark } from "./icons";
import { DIRECT_X_FEED } from "./protocol";
import { el } from "./render";
import { isDark, summaryLimit } from "./site";
import { ask } from "./watch";
import { captionTracks, createSelection, type Player, same } from "./x-selection";

// Locate siblings by ownership, not localized headings or the order of recommendations.
function column(author?: string) {
  const search = document.querySelector(
    "aside input:is([role=combobox],[type=search]),aside [role=search]",
  );
  if (!search || !search.getBoundingClientRect().width) return;
  for (
    let block: Element | null = search;
    block && block.localName !== "aside";
    block = block.parentElement
  ) {
    const sections = block.parentElement?.querySelectorAll(":scope > section");
    if (!sections?.length) continue;
    const people = author && [...sections].find((s) => s.querySelector(`a[href="/${author}"]`));
    const anchor = people || block;
    const rect = anchor.getBoundingClientRect();
    if (rect.width >= 260) return { anchor, rect };
  }
  return;
}

function entry(
  player: Player,
  inline: boolean,
  linkOnly: boolean,
  choose: ReturnType<typeof createSelection>["choose"],
) {
  const { ref, video } = player;
  const host = el("div", { "data-sidesloth-x": inline ? "card" : "pick" });
  const root = host.attachShadow({ mode: "open" });
  const label = el("span");
  const note = el("small", { role: "status" });
  const button = linkOnly
    ? el("a", { href: ref.url, target: "_blank", rel: "noopener noreferrer" }, mark(), label)
    : el("button", { type: "button" }, mark(), label);
  const style = el(
    "style",
    {},
    `:host{all:initial;display:block;font:14px/1.4 system-ui;color:light-dark(#222221,#e6e5e2)}:is(a,button),small:not(:empty){display:flex;align-items:center;gap:6px;background:light-dark(white,#1e1e1d);color:inherit;border:1px solid #8885;padding:8px 12px;border-radius:12px;font:inherit}:is(a,button){width:100%;cursor:pointer;text-decoration:none;box-sizing:border-box}:is(a,button):hover{border-color:#888}:is(a,button):focus-visible{outline:2px solid #1d9bf0}svg{width:22px;height:22px}small:not(:empty){font-size:13px;max-width:230px;flex-wrap:wrap}:host([data-sidesloth-x=pick]){position:fixed;z-index:5}:host([data-sidesloth-x=pick]) :is(a,button){padding:5px;background:#222e;color:white;border-radius:20px;width:auto}@media(hover:hover){:host([data-sidesloth-x=pick]) :is(a,button):not(:hover,:focus-visible) span{display:none}}`,
  );
  root.append(style, button, note);
  button.onclick = (e) => {
    if (!e.isTrusted || !video.isConnected || !same(xVideo(video), ref)) return e.preventDefault();
    if (!linkOnly) void choose(player, note);
  };
  for (const type of ["click", "keydown", "keyup"])
    host.addEventListener(type, (e) => e.stopPropagation());
  const update = (selected: boolean) => {
    const track = captionTracks(video)[0];
    const action = msg(
      linkOnly
        ? "video_x_original"
        : selected
          ? "video_x_view"
          : track
            ? "video_x_summary"
            : "video_x_check",
    );
    const time = Number.isFinite(video.duration) ? ` · ${clock(video.duration)}` : "";
    const text = inline ? `${action} · ${track?.language || "CC"}${time}` : action;
    if (label.textContent === text) return;
    label.textContent = text;
    button.setAttribute("aria-label", `${action} @${ref.author}${time}`);
    host.style.colorScheme = isDark(document.body) ? "dark" : "light";
  };
  return { host, ref, inline, update };
}

function follow(route: string, signal: AbortSignal) {
  const home = route === "home";
  const videos = new Set<HTMLVideoElement>();
  const visible = new Set<HTMLVideoElement>();
  const entries = new Map<HTMLVideoElement, ReturnType<typeof entry>>();
  const find = (ref: XVideo) => {
    const matches = [...videos].filter((v) => v.isConnected && same(xVideo(v), ref));
    const video = matches[0];
    return video && matches.length === 1 ? { video, ref } : undefined;
  };
  let frame = 0;
  const refresh = () => {
    if (!frame && !signal.aborted && !document.hidden) frame = requestAnimationFrame(draw);
  };
  const selection = createSelection(find, refresh);
  const { box } = selection;
  const card = box.host;
  let hover: HTMLVideoElement | undefined;
  const remove = (v: HTMLVideoElement) => {
    entries.get(v)?.host.remove();
    entries.delete(v);
  };
  let placed: HTMLElement | undefined;
  let lastAnchor: Element | undefined;
  let repairs = 0;
  function draw() {
    frame = 0;
    const selected = selection.selected();
    const players: Player[] = [];
    for (const video of home ? visible : videos) {
      const ref = xVideo(video);
      if (ref && (home || ref.postId === route)) players.push({ video, ref });
    }
    const rail =
      home && !selected
        ? undefined
        : column(home ? undefined : (selected ?? players[0]?.ref)?.author);
    if (lastAnchor !== rail?.anchor) {
      lastAnchor = rail?.anchor;
      placed = undefined;
      repairs = 0;
    }
    const inline = !home && rail && repairs < 3;
    const blocked =
      !!document.fullscreenElement ||
      !!document.querySelector("[role=dialog][aria-modal=true],dialog[open]");
    const keep = new Set<HTMLVideoElement>();
    if (!blocked)
      for (const player of players) {
        const { video, ref } = player;
        const alone = !!inline && players.length === 1;
        if (alone && selected) continue;
        if (!alone && !visible.has(video)) continue;
        if (!captionTracks(video).length && hover !== video && !video.matches(":focus")) continue;
        const rect = video.getBoundingClientRect();
        if (
          !rect.width ||
          !rect.height ||
          (!alone && (rect.top < -8 || rect.top > innerHeight - 38))
        )
          continue;
        keep.add(video);
        let item = entries.get(video);
        if (!item || !same(item.ref, ref) || item.inline !== alone) {
          remove(video);
          item = entry(player, alone, home && !DIRECT_X_FEED, selection.choose);
          entries.set(video, item);
        }
        item.update(!!selected && same(selected, ref));
        if (alone && rail) {
          if (rail.anchor.nextElementSibling !== item.host) {
            if (placed === item.host) repairs++;
            placed = item.host;
            rail.anchor.after(item.host);
          }
        } else {
          if (!item.host.isConnected) document.body.append(item.host);
          item.host.style.left = `${rect.left + 10}px`;
          item.host.style.top = `${rect.top + 10}px`;
        }
      }
    for (const v of entries.keys()) if (!keep.has(v)) remove(v);
    if (!selected) {
      if (!entries.size) placed = undefined;
      return;
    }
    card.style.display = blocked ? "none" : "block";
    if (inline && rail) {
      if (rail.anchor.nextElementSibling !== card) {
        if (placed === card) repairs++;
        placed = card;
        rail.anchor.after(card);
      }
      card.style.position = "static";
      card.style.width = "auto";
      const picture = players.find((p) => same(selected, p.ref))?.video.getBoundingClientRect();
      card.style.setProperty(
        "--summary-limit",
        `${summaryLimit(card.getBoundingClientRect(), picture)}px`,
      );
    } else {
      if (card.parentElement !== document.body) document.body.append(card);
      const top = Math.max(60, (rail?.rect.bottom ?? 0) + 12);
      const side = home && rail && top + 236 <= innerHeight;
      Object.assign(card.style, {
        position: "fixed",
        zIndex: "6",
        left: side ? `${rail.rect.left}px` : "8px",
        width: side ? `${rail.rect.width}px` : "calc(100% - 16px)",
        top: side ? `${top}px` : "auto",
        bottom: side ? "auto" : "8px",
      });
      card.style.setProperty(
        "--summary-limit",
        side ? `${Math.min(560, innerHeight - top - 16)}px` : "min(420px,55dvh)",
      );
    }
    box.setDark(isDark(card));
  }

  const intersection = new IntersectionObserver((changes) => {
    for (const change of changes) {
      const video = change.target as HTMLVideoElement;
      if (change.isIntersecting && videos.has(video)) visible.add(video);
      else visible.delete(video);
    }
    refresh();
  });
  const resize = new ResizeObserver(refresh);
  const observe = (video: HTMLVideoElement) => {
    if (videos.has(video) || !video.closest("main article")) return;
    videos.add(video);
    intersection.observe(video);
    resize.observe(video);
    for (const event of ["addtrack", "change", "removetrack"])
      video.textTracks.addEventListener(event, refresh);
  };
  const forget = (video: HTMLVideoElement) => {
    if (hover === video) hover = undefined;
    videos.delete(video);
    visible.delete(video);
    remove(video);
    intersection.unobserve(video);
    resize.unobserve(video);
    for (const event of ["addtrack", "change", "removetrack"])
      video.textTracks.removeEventListener(event, refresh);
  };
  const changes = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) {
        if (node instanceof HTMLVideoElement) observe(node);
        else if (node instanceof Element) node.querySelectorAll("video").forEach(observe);
      }
    for (const v of videos) if (!v.isConnected || !v.closest("main article")) forget(v);
    refresh();
  });
  const resume = () => {
    changes.disconnect();
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame = 0;
      for (const video of videos) forget(video);
      return;
    }
    document.querySelectorAll<HTMLVideoElement>("main article video").forEach(observe);
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["poster", "href", "aria-modal"],
    });
    refresh();
  };
  const over = (event: Event) => {
    if (!(event.target instanceof Element) || event.target.hasAttribute("data-sidesloth-x")) return;
    hover =
      event.target.closest('[role="group"]')?.querySelector("video") ??
      (event.target instanceof HTMLVideoElement ? event.target : undefined);
    refresh();
  };
  document.addEventListener("pointerover", over, { signal });
  document.addEventListener("loadedmetadata", refresh, { capture: true, signal });
  document.addEventListener("focusin", over, { signal });
  document.addEventListener(
    "timeupdate",
    (event) => {
      const selected = selection.selected();
      const v = event.target;
      if (selected && v instanceof HTMLVideoElement && visible.has(v) && same(xVideo(v), selected))
        box.playing(v.currentTime);
    },
    { capture: true, signal },
  );
  document.addEventListener("visibilitychange", resume, { signal });
  document.addEventListener("fullscreenchange", refresh, { signal });
  window.addEventListener("resize", refresh, { signal });
  window.addEventListener("scroll", refresh, { signal, passive: true });
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.isTrusted && event.key === "Escape" && selection.selected()) selection.close();
    },
    { signal },
  );
  signal.addEventListener("abort", () => {
    changes.disconnect();
    for (const video of videos) forget(video);
    resize.disconnect();
    intersection.disconnect();
    cancelAnimationFrame(frame);
    selection.close();
  });
  resume();
}

export function watchX() {
  const life = new AbortController();
  let session: AbortController | undefined;
  let route: string | null = null;
  const check = () => {
    const next = xRoute(location.href);
    if (next === route) return;
    session?.abort();
    route = next;
    if (!next) return;
    session = new AbortController();
    const { signal } = session;
    const disconnect = ask(
      { type: "messages" },
      (event) => {
        if (signal.aborted) return;
        if (event.type === "hidden") stop();
        if (event.type === "messages") {
          setMessages(event.messages);
          follow(next, signal);
        }
      },
      () => {},
    );
    signal.addEventListener("abort", disconnect);
  };
  function stop() {
    life.abort();
    session?.abort();
    browser.runtime.onMessage.removeListener(revoke);
  }
  function revoke(message: unknown, sender: Browser.runtime.MessageSender) {
    if (sender.id === browser.runtime.id && message === "stop-x-video") stop();
  }
  browser.runtime.onMessage.addListener(revoke);
  navigation.addEventListener("currententrychange", check, { signal: life.signal });
  window.addEventListener("pagehide", stop, { signal: life.signal });
  check();
}
