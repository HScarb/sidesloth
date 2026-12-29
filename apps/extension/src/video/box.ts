// The box itself: one fixed set of elements in a shadow root, repainted from
// a small state. It knows nothing about the page or the background.
import type { VideoSite } from "@sidesloth/adapters";
import { splitVideo } from "@sidesloth/core/video";
import { msg } from "../ui/i18n";
import css from "./box.css?raw";
import { icon, mark } from "./icons";
import { createTextView, el, plainText } from "./render";

export type BoxAction =
  "start" | "again" | "stop" | "auto" | "hide" | "undo" | "retry" | "settings";
export type BoxState =
  | { at: "busy"; label: string }
  | { at: "writing" }
  /** Finished or stopped; label says by which model, or that it was stopped. */
  | { at: "done"; label: string; revision?: string | undefined }
  | {
      at: "note";
      text: string;
      /** The exact error, in small print. */
      detail?: string;
      warn?: boolean;
      action?: { name: BoxAction; label: string };
    };

export type Box = ReturnType<typeof createBox>;
type Handlers = {
  act(name: BoxAction): void;
  ask?(revision?: string, chapterIndex?: number): void;
  seek(seconds: number): void;
};

function iconButton(name: Parameters<typeof icon>[0], label: string) {
  return el(
    "button",
    { type: "button", class: "icon", title: label, "aria-label": label },
    icon(name),
  );
}
const button = (label: string, attributes: Record<string, string> = {}) =>
  el("button", { type: "button", ...attributes }, label);

function createParts() {
  const parts = {
    dot: el("span", { class: "dot" }),
    status: el("span", { class: "status", role: "status" }),
    stop: iconButton("stop", msg("video_stop")),
    again: iconButton("redo", msg("video_redo")),
    more: iconButton("more", msg("video_more")),
    fold: iconButton("fold", msg("video_fold")),
    summaryTab: button(msg("video_tab_summary"), { role: "tab" }),
    chaptersTab: button(msg("video_tab_chapters"), { role: "tab" }),
    summary: el("div", { class: "scroll", role: "tabpanel", tabindex: "0" }),
    chapters: el("div", { class: "scroll timed", role: "tabpanel", tabindex: "0" }),
    empty: el("p", { class: "empty" }),
    source: el("small"),
    copy: button(msg("video_copy"), { class: "btn" }),
    ask: button(msg("video_ask"), { class: "btn main" }),
    noteText: el("p"),
    noteDetail: el("small"),
    noteAction: button("", { class: "btn" }),
    auto: button(msg("video_auto"), { role: "menuitemcheckbox" }),
    hide: button(msg("video_hide"), { role: "menuitem" }),
  };
  const name = el("strong", { class: "name" }, msg("video_title"));
  const { dot, status, stop, again, more, fold } = parts;
  more.setAttribute("aria-haspopup", "menu");
  const head = el("div", { class: "head" }, mark(), name, dot, status, stop, again, more, fold);
  const tabs = el("div", { class: "tabs", role: "tablist" }, parts.summaryTab, parts.chaptersTab);
  const panels = el("div", { class: "panels" }, parts.summary, parts.chapters);
  const foot = el("div", { class: "foot" }, parts.source, parts.copy, parts.ask);
  const words = el("div", { class: "words" }, parts.noteText, parts.noteDetail);
  const note = el("div", { class: "note" }, words, parts.noteAction);
  const menu = el("div", { class: "menu", role: "menu" }, parts.auto, parts.hide);
  const card = el(
    "section",
    { class: "card", "aria-label": msg("video_title") },
    ...[head, note, tabs, panels, foot, menu],
  );
  return { ...parts, head, name, card, tabs, panels, foot, note, menu };
}
type Parts = ReturnType<typeof createParts>;

type View = { state: BoxState; tab: "summary" | "chapters"; isFolded: boolean; auto: boolean };

function paint(ui: Parts, { state, tab, isFolded, auto }: View, isMenuOpen: boolean) {
  const isBusy = state.at === "busy" || state.at === "writing";
  const hasText = state.at === "writing" || state.at === "done";
  const isOpen = hasText && !isFolded;
  ui.card.classList.toggle("writing", state.at === "writing" && !isFolded);
  ui.dot.hidden = ui.stop.hidden = !isBusy;
  ui.status.textContent =
    state.at === "busy" ? state.label : state.at === "writing" ? msg("video_writing") : "";
  ui.again.hidden = state.at !== "done";
  ui.fold.hidden = !hasText;
  const foldLabel = isFolded ? "video_unfold" : "video_fold";
  if (ui.fold.dataset.label !== foldLabel) {
    ui.fold.dataset.label = foldLabel;
    ui.fold.replaceChildren(icon(isFolded ? "unfold" : "fold"));
    ui.fold.title = msg(foldLabel);
    ui.fold.setAttribute("aria-label", msg(foldLabel));
  }
  ui.note.hidden = state.at !== "note";
  if (state.at === "note") {
    ui.note.classList.toggle("warn", !!state.warn);
    ui.noteText.textContent = state.text;
    ui.noteDetail.textContent = state.detail ?? "";
    ui.noteDetail.hidden = !state.detail;
    ui.noteAction.hidden = !state.action;
    ui.noteAction.textContent = state.action?.label ?? "";
    ui.noteAction.classList.toggle("main", state.action?.name === "start");
  }
  ui.tabs.hidden = ui.panels.hidden = !isOpen;
  ui.summaryTab.setAttribute("aria-selected", String(tab === "summary"));
  ui.chaptersTab.setAttribute("aria-selected", String(tab === "chapters"));
  ui.summary.inert = tab !== "summary";
  ui.chapters.inert = tab !== "chapters";
  ui.foot.hidden = !isOpen || state.at !== "done";
  ui.source.textContent = state.at === "done" ? state.label : "";
  ui.auto.setAttribute("aria-checked", String(auto));
  ui.menu.hidden = !isMenuOpen;
  ui.more.setAttribute("aria-expanded", String(isMenuOpen));
}

export function createBox(site: VideoSite | "x", handlers: Handlers) {
  const host = el("div", { "data-site": site, "data-sidesloth-video": "" });
  const root = host.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  const ui = createParts();
  if (site === "x") {
    ui.ask.remove();
    ui.more.remove();
    ui.menu.remove();
  }
  root.append(ui.card);

  let view: View = {
    state: { at: "busy", label: msg("video_reading") },
    tab: "summary",
    isFolded: false,
    auto: true,
  };
  let isMenuOpen = false;
  let text = "";
  let frame = 0;
  let now = -1;
  const showSummary = createTextView(ui.summary, false);
  const showChapters = createTextView(ui.chapters, true);

  const change = (next: Partial<View>) => {
    view = { ...view, ...next };
    paint(ui, view, isMenuOpen);
  };
  const setMenu = (isOpen: boolean) => {
    isMenuOpen = isOpen;
    change({});
  };

  const follow = () => {
    const rows = [...ui.chapters.querySelectorAll<HTMLElement>("[data-t]")];
    const current = rows.findLast((row) => Number(row.dataset.t) <= now);
    for (const row of rows) row.classList.toggle("now", row === current);
  };
  const paintText = () => {
    frame = 0;
    const { summary, chapters } = splitVideo(text);
    showSummary(summary);
    const { state } = view;
    showChapters(
      chapters,
      site !== "x" && state.at === "done" && state.revision
        ? (index) => {
            if (view.state === state) handlers.ask?.(state.revision, index);
          }
        : undefined,
    );
    if (chapters) ui.empty.remove();
    else {
      ui.empty.textContent = msg(
        view.state.at === "writing" ? "video_chapters_later" : "video_chapters_none",
      );
      ui.chapters.append(ui.empty);
    }
    follow();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paintText);
  };

  const copy = async () => {
    const isCopied = await navigator.clipboard.writeText(plainText(text)).then(
      () => true,
      () => false,
    );
    ui.copy.textContent = msg(isCopied ? "copied" : "copy_failed");
    setTimeout(() => {
      ui.copy.textContent = msg("video_copy");
    }, 1500);
  };

  // A page can fake clicks; only the reader's own may cost money or change settings.
  const onClick = (node: HTMLElement, run: () => void) =>
    node.addEventListener("click", (event) => {
      if (event.isTrusted) run();
    });
  const act = (node: HTMLElement, name: BoxAction) =>
    onClick(node, () => {
      setMenu(false);
      handlers.act(name);
    });
  act(ui.stop, "stop");
  act(ui.again, "again");
  act(ui.auto, "auto");
  act(ui.hide, "hide");
  onClick(ui.ask, () => {
    if (view.state.at === "done") handlers.ask?.(view.state.revision);
  });
  onClick(ui.noteAction, () => {
    if (view.state.at === "note" && view.state.action) handlers.act(view.state.action.name);
  });
  onClick(ui.more, () => {
    setMenu(!isMenuOpen);
    if (isMenuOpen) ui.auto.focus();
  });
  onClick(ui.fold, () => change({ isFolded: !view.isFolded }));
  onClick(ui.summaryTab, () => change({ tab: "summary" }));
  onClick(ui.chaptersTab, () => change({ tab: "chapters" }));
  onClick(ui.copy, () => void copy());
  ui.card.addEventListener("click", (event) => {
    const time = event.target instanceof Element ? event.target.closest("[data-seek]") : null;
    if (event.isTrusted && time) handlers.seek(Number(time.getAttribute("data-seek")));
    else if (isMenuOpen && !event.composedPath().includes(ui.more)) setMenu(false);
  });
  ui.card.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isMenuOpen) return;
    setMenu(false);
    ui.more.focus();
  });
  // Keys pressed in the box are not the site's shortcuts.
  for (const type of ["keydown", "keypress", "keyup"])
    host.addEventListener(type, (event) => event.stopPropagation());
  paint(ui, view, false);

  return {
    host,
    head: ui.head,
    title: ui.name,
    expand: () => change({ isFolded: false }),
    closeMenu: () => setMenu(false),
    setDark: (isDark: boolean) => ui.card.classList.toggle("dark", isDark),
    setAuto: (auto: boolean) => change({ auto }),
    isAuto: () => view.auto,
    hasText: () => text.trim() !== "",
    set(state: BoxState) {
      change({ state });
      schedule();
    },
    /** A new run: empty, open and on the first tab. */
    reset(state: BoxState) {
      text = "";
      ui.summary.scrollTop = ui.chapters.scrollTop = 0;
      change({ state, tab: "summary", isFolded: false });
      schedule();
    },
    add(part: string) {
      text += part;
      schedule();
    },
    playing(seconds: number) {
      now = seconds;
      if (view.state.at !== "note" && !view.isFolded && view.tab === "chapters") follow();
    },
    dispose() {
      cancelAnimationFrame(frame);
      host.remove();
    },
  };
}
