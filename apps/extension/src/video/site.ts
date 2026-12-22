// Where the box goes on each site and what the page is doing. Selectors were
// checked on 2026-12-22; when a site changes them the box stays away.
import type { VideoSite } from "@sidesloth/adapters";

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const isShown = (node: HTMLElement | null) => !!node && getComputedStyle(node).display !== "none";

type Place = { parent: HTMLElement; before: Node | null };

function placeOn(site: VideoSite): Place | null {
  if (site === "bilibili") {
    const up = find(".right-container-inner .up-panel-container");
    return up?.parentElement ? { parent: up.parentElement, before: up.nextSibling } : null;
  }
  const side = find("ytd-watch-flexy #secondary");
  if (side && isShown(side)) return { parent: side, before: side.firstChild };
  // Narrow windows hide the side column; the box then follows the video's description.
  const meta = find("ytd-watch-flexy #below ytd-watch-metadata");
  return meta?.parentElement ? { parent: meta.parentElement, before: meta.nextSibling } : null;
}

/** Puts the box where it belongs now; false while the page has no place for it. */
export function place(site: VideoSite, box: HTMLElement): boolean {
  const target = placeOn(site);
  if (!target) return false;
  if (box.parentElement !== target.parent) target.parent.insertBefore(box, target.before);
  return true;
}

const PLACE_MS = 15_000;

/** Waits for the page to build its column, without polling. */
export function whenPlaced(site: VideoSite, box: HTMLElement, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (place(site, box)) return resolve(true);
    const finish = (isPlaced: boolean) => {
      observer.disconnect();
      clearTimeout(timer);
      resolve(isPlaced);
    };
    const observer = new MutationObserver(() => {
      if (place(site, box)) finish(true);
    });
    const timer = setTimeout(() => finish(false), PLACE_MS);
    signal.addEventListener("abort", () => finish(false), { once: true });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
}

/** The page's own look decides, not the system's: the first painted background behind the box. */
export function isDark(box: HTMLElement): boolean {
  for (let node = box.parentElement; node; node = node.parentElement) {
    const [r = 0, g = 0, b = 0, alpha = 1] = (
      getComputedStyle(node).backgroundColor.match(/[\d.]+/g) ?? []
    ).map(Number);
    if (alpha > 0.5) return 0.299 * r + 0.587 * g + 0.114 * b < 128;
  }
  return false;
}

export const mainVideo = () =>
  document.querySelector<HTMLVideoElement>("#movie_player video, #bilibili-player video");

const AD_MS = 40_000;

/** Resolves true when YouTube's ad is over, false when it takes too long. */
export function whenAdEnds(signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const player = find("#movie_player");
    if (!player?.classList.contains("ad-showing")) return resolve(true);
    const finish = (isOver: boolean) => {
      observer.disconnect();
      clearTimeout(timer);
      resolve(isOver);
    };
    const observer = new MutationObserver(() => {
      if (!player.classList.contains("ad-showing")) finish(true);
    });
    const timer = setTimeout(() => finish(false), AD_MS);
    signal.addEventListener("abort", () => finish(false), { once: true });
    observer.observe(player, { attributes: true, attributeFilter: ["class"] });
  });
}
