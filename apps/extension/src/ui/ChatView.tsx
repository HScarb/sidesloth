import type { AgentTab, Citation, Excerpt, Mode, Source } from "@sidesloth/core";
import { MAX_FILES } from "@sidesloth/core/budget";
import { displayName, findModel, imageSupport, pdfSupport } from "@sidesloth/llm/settings";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  Loading,
  lazy,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { benchStall } from "../bench-faults";
import type { Chat } from "../chat/chat";
import type { CitationOutcome } from "../chat/types";
import type { MarkdownDocument } from "../markdown/document";
import { Excerpts, PageChips } from "./Attached";
import { errorMessage } from "./errors";
import { DraftFiles, DropZone, FileNotes, ImageView, type Viewed } from "./Files";
import { Icon } from "./Icon";
import { type MessageKey, msg } from "./i18n";
import { MessageList } from "./MessageList";
import { type MenuControls, ModelMenu } from "./ModelMenu";
import { ModeMenu } from "./ModeMenu";
import { PageDetails } from "./PageDetails";
import { Popup } from "./Popup";
import { createRecording, RecordingActions } from "./recording/client";
import { AgentRecordings, pendingConsent, RecordingChip } from "./recording/Indicators";
import { type Suggestion, suggestions } from "./suggestions";
import { mention, type Picker, type PickerAction, TabPicker } from "./TabPicker";
import { VideoContext } from "./VideoContext";

/** Other text files can still be dropped or pasted: what counts is their content. */
const ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,application/pdf,text/*,.md,.csv,.tsv,.json,.jsonl,.xml,.yaml,.yml,.toml,.log,.sql,.ts,.tsx,.py,.go,.rs,.java";
const HistoryView = lazy(() => import("./HistoryView"));
const NetworkPanel = lazy(() => import("./recording/NetworkPanel"));
const RecordingPanel = lazy(() => import("./recording/RecordingPanel"));
const DocumentReader = lazy(() => import("./documents/Reader"));
type Fallback = Exclude<CitationOutcome, "shown">;
const fallbackText: Record<Fallback["fallback"], MessageKey> = {
  "not-found": "cite_not_found",
  ambiguous: "cite_ambiguous",
  "content-changed": "cite_content_changed",
  "other-page": "cite_other_page",
};

export const ChatView: Component<{ chat: Chat; onSettings: () => void }> = (props) => {
  const state = () => props.chat.state;
  let input!: HTMLTextAreaElement;
  let historyButton!: HTMLButtonElement;
  let plus!: HTMLButtonElement;
  let recordButton!: HTMLButtonElement;
  let sources: MenuControls | undefined;
  const [network, showNetwork] = createSignal(false);
  const resetMenus = () => {
    setPage(false);
    setPicker(null);
  };
  const recording = createRecording(() => props.chat);
  const isRecording = createMemo(() => !!recording.live());
  const recordLabel = () => msg(isRecording() ? "record_stop" : "network_menu");
  const RecordIcon: Component = () => (
    <>
      {" "}
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24">
        <path
          d="m6 5-5 7 5 7m12-14 5 7-5 7"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <rect x="8" y="8" width="8" height="8" rx={isRecording() ? 1 : 4} fill="currentColor" />
      </svg>
      <span
        aria-hidden="true"
        class="pointer-events-none absolute bottom-full left-0 z-10 hidden w-max max-w-[65vw] rounded-md bg-action px-2 py-1 text-xs whitespace-normal text-on-action group-hover:block group-focus-visible:block"
      >
        {recordLabel()}
      </span>
    </>
  );
  createEffect(isRecording, (live) => {
    if (live) recordButton.focus();
  });
  const closeRecording = () => {
    recording.close();
    showNetwork(false);
    onSettled(() => {
      sources?.focus();
    });
  };
  let fileInput!: HTMLInputElement;
  const [viewing, setViewing] = createSignal<Viewed | null>(null);
  const [history, setHistory] = createSignal(false);
  const [documentView, setDocumentView] = createSignal<{
    file: MarkdownDocument;
    supplement: boolean;
    chat: string | null;
  } | null>(null);
  const [documentError, setDocumentError] = createSignal<MessageKey>();
  const reading = () => (documentView()?.chat === state().conversationId ? documentView() : null);
  let request = 0;
  const closeDocument = () => {
    request++;
    setDocumentView(null);
    setDocumentError(undefined);
    setFallback(null);
    citation++;
  };
  const attach = async (file: MarkdownDocument) => {
    const signal = props.chat.draftSignal;
    const mine = ++request;
    const added = await props.chat.attachMarkdown(file);
    if (signal.aborted || mine !== request) return;
    closeDocument();
    if (!added) setDocumentError("md_attach_failed");
    onSettled(() => input.focus());
  };
  const openDocument = async (id: string, action?: "attach" | "supplement") => {
    const mine = ++request;
    const signal = props.chat.draftSignal;
    const chat = state().conversationId;
    setDocumentError(undefined);
    setPicker(null);
    setPage(false);
    setFallback(null);
    citation++;
    const file = await props.chat.loadMarkdown(id);
    if (signal.aborted || mine !== request || chat !== state().conversationId) return;
    if (!file) return setDocumentError("md_unavailable");
    if (action === "attach") return attach(file);
    setDocumentView({ file, supplement: action === "supplement", chat });
  };
  const [recordingId, setRecordingId] = createSignal<string>();
  const showHistory = (id?: string) => {
    setPage(false);
    setRecordingId(id);
    setHistory(true);
  };
  const [page, setPage] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [picker, setPicker] = createSignal<Picker | null>(null);
  let composing = false;
  const refs = createMemo(() => state().refs.filter((ref) => ref.tabId !== state().target?.tabId));
  const count = () => refs().length + Number(state().includePage);
  /** The page's selection, until it is added; removing or sending it offers it again. */
  const offered = createMemo(() => {
    const text = state().selection?.text;
    const tabId = state().target?.tabId;
    return state().excerpts.some((e) => e.tabId === tabId && e.text === text) ? undefined : text;
  });
  const [fallback, setFallback] = createSignal<{ id: string | null; note: Fallback } | null>(null);
  const documentAlert = () => {
    const note = fallback()?.note;
    return documentError() ?? (reading() && note ? fallbackText[note.fallback] : undefined);
  };
  let menu: MenuControls | undefined;
  const openMenu = () => menu?.open(false);
  const model = () => {
    const read = props.chat.models();
    return read.status === "ok" ? findModel(read.settings, read.choice.selected) : null;
  };
  let revision = 0;
  let citation = 0;
  const [connecting, setConnecting] = createSignal(false);
  let setup: AbortController | undefined;
  const edit = (text: string) => {
    revision++;
    setup?.abort();
    setDraft(text);
  };
  const connect = async () => {
    if (connecting()) return;
    const mine = revision;
    setup = new AbortController();
    setConnecting(true);
    const returned = await props.chat.connectModel(setup.signal);
    setup = undefined;
    setConnecting(false);
    if (returned && mine === revision) input.focus();
  };
  const detect = () => {
    const next = mention(input);
    if (next) setPage(false);
    setPicker(next);
  };
  const closePicker = (selected = false) => {
    const match = picker();
    if (selected && match && match.start >= 0) {
      input.setRangeText("", match.start, match.start + match.query.length + 1, "start");
      edit(input.value);
    }
    // The + menu goes back to its button, a mention to the text it was typed in.
    const back = match?.start === -1 ? plus : input;
    setPicker(null);
    back.focus();
  };
  const addFiles = (files: readonly File[]) => {
    if (!files.length) return;
    setPicker(null);
    setHistory(false);
    input.focus();
    void props.chat.addFiles(files);
  };
  const actions = (): PickerAction[] => {
    const full = state().files.length >= MAX_FILES ? msg("tabs_full") : "";
    const found = model()?.model;
    const blind = found && imageSupport(found) === false ? msg("capture_no_images") : "";
    const closed = state().access === "unsupported" ? msg("capture_unsupported") : "";
    return [
      {
        id: "capture",
        icon: "crop",
        label: msg("capture_page"),
        reason: full || closed || blind,
        run: () => {
          setPicker(null);
          input.focus();
          void props.chat.capture();
        },
      },
      {
        id: "files",
        icon: "clip",
        label: msg("files_upload"),
        reason: full,
        run: () => {
          closePicker();
          fileInput.click();
        },
      },
    ];
  };
  const select = (id?: string) => {
    setHistory(false);
    setPage(false);
    setPicker(null);
    setViewing(null);
    closeDocument();
    edit("");
    if (id) void props.chat.selectConversation(id);
    else void props.chat.newConversation();
    onSettled(() => {
      input.focus();
    });
  };
  const busyDraft = () =>
    state().sending ||
    state().addingFiles ||
    state().capturing ||
    !!state().recording ||
    network() ||
    !!recording.panel();
  const hasMaterials = () => state().refs.length || state().excerpts.length || state().files.length;
  const enterVideo = (park: boolean) => {
    if (busyDraft() || !props.chat.takeVideo(input.value, park)) return;
    setHistory(false);
    setPicker(null);
    setPage(false);
    setFallback(null);
    setViewing(null);
    citation++;
    edit("");
    input.focus();
  };
  createEffect(
    () => state().videoOffer,
    (offer) => {
      if (!offer) return;
      setHistory(false);
      if (
        !input.value &&
        !state().conversationId &&
        !state().video &&
        !hasMaterials() &&
        !busyDraft() &&
        !composing
      )
        enterVideo(false);
    },
  );
  const returnDraft = () => {
    if (input.value || busyDraft() || hasMaterials()) return;
    const text = props.chat.returnToDraft();
    if (text === undefined) return;
    setPage(false);
    setPicker(null);
    edit(text);
    input.focus();
  };
  const closeHistory = () => {
    setHistory(false);
    onSettled(() => {
      historyButton.focus();
    });
  };
  const cite = async (source: Citation | Source | Excerpt) => {
    const mine = ++citation;
    const id = state().conversationId;
    const outcome = await ("n" in source
      ? props.chat.openExcerpt(source)
      : props.chat.openCitation(source));
    if (mine === citation && state().conversationId === id) {
      setFallback(outcome === "shown" ? null : { id, note: outcome });
    }
  };
  const needsGrant = () => state().access === "needs-grant" || state().access === "denied";
  const unsupported = () => state().toolSupport === false;
  const mode = () => (unsupported() ? "qa" : state().mode);
  const placeholder = () => {
    if (state().capturing) return msg("capture_waiting");
    if (state().files.length) return msg("files_question");
    if (state().excerpts.length) return msg("excerpt_question");
    if (mode() === "agent") return msg(state().includePage ? "agent_label" : "agent_general");
    if (refs().length) return msg("tabs_question");
    return msg(state().includePage ? "question_label" : "question_general");
  };
  const status = () => {
    const last = state().messages.at(-1)?.metadata;
    return last && "turn" in last ? last.turn.status : null;
  };
  const running = () => status() === "running";
  const markdownBusy = () =>
    running() ||
    status() === "waiting" ||
    state().sending ||
    state().capturing ||
    !!state().recording ||
    isRecording();
  const canExtract = () =>
    state().includePage &&
    !state().video &&
    !offered() &&
    !markdownBusy() &&
    state().access !== "unsupported";
  const extract = () => {
    if (markdownBusy()) return;
    closeDocument();
    setPicker(null);
    setPage(false);
    void props.chat.extractMarkdown();
  };
  const process = (kind: "supplement" | "digest", sections?: string[]) => {
    const file = reading()?.file;
    const recipient = props.chat.recordingRecipient();
    if (!file || !recipient || markdownBusy()) return;
    closeDocument();
    void props.chat.processMarkdown(file, kind, recipient.recipient, sections);
  };
  const noModel = () => !model();
  const modelName = () => {
    const found = model();
    return found ? displayName(found.model) : "";
  };
  const blocked = createMemo(() => {
    const found = model()?.model;
    if (!found) return [];
    const images = imageSupport(found) === false;
    const pdf = pdfSupport(found) === false;
    return state().files.filter(({ kind }) => (kind === "image" ? images : kind === "pdf" && pdf));
  });
  const blockedText = () => {
    const kinds = new Set(blocked().map(({ kind }) => kind));
    if (kinds.size > 1) return msg("files_no_media", modelName());
    return msg(kinds.has("pdf") ? "files_no_pdf" : "files_no_images", modelName());
  };
  const stop = () => running() || (status() === "waiting" && !draft().trim());
  const canSend = (selection: Mode) => {
    if (
      noModel() ||
      running() ||
      state().sending ||
      state().addingFiles ||
      blocked().length ||
      pendingConsent(props.chat)
    )
      return false;
    if (
      state().includePage &&
      ((needsGrant() && selection === "qa") ||
        state().access === "unsupported" ||
        !state().target?.url)
    ) {
      setPage(true);
      return false;
    }
    setPage(false);
    return true;
  };
  const choices = createMemo<readonly Suggestion[]>(() => {
    const s = state();
    if (
      s.recording ||
      s.sending ||
      s.addingFiles ||
      s.capturing ||
      running() ||
      status() === "waiting"
    )
      return [];
    if (noModel() || blocked().length) return [];
    if (
      s.includePage &&
      (s.access !== "granted" ||
        !s.target?.url ||
        s.doc.status === "failed" ||
        s.doc.status === "no-access")
    )
      return [];
    if (refs().some((tab) => tab.access !== "granted")) return [];
    return suggestions(
      {
        pages: count(),
        current: s.includePage,
        excerpts: s.excerpts.length,
        files: s.files,
      },
      s.video ? (s.video.start === undefined ? "summary" : "chapter") : undefined,
    );
  });
  const single = () => choices().includes("summary");
  const summarize = () => {
    if (single() && canSend("qa")) void props.chat.summarize();
  };
  let summaryRevision = -1;
  const send = async (text: string, selection: Mode) => {
    // Only an untouched, standalone summary request can use the fixed flow.
    const fixed = revision === summaryRevision && single();
    if (!text || !canSend(fixed ? "qa" : selection)) return;
    setPicker(null);
    const mine = revision;
    const accepted = await (fixed ? props.chat.summarize() : props.chat.ask(text, selection));
    // A late receipt must not clear text typed since the click, even if identical.
    if (accepted && mine === revision) edit("");
  };
  const fill = (action: Suggestion) => {
    const text = action === "summary" ? msg("summarize_page") : msg(`suggest_${action}`);
    const before = input.value;
    setPicker(null);
    edit(before ? `${before}\n${text}` : text);
    if (!before && action === "summary") summaryRevision = revision;
    input.focus();
  };
  const compare = async (tab: AgentTab) => {
    const match = picker();
    const mine = revision;
    const id = state().conversationId;
    if (!choices().includes("compare") || !(await props.chat.toggleRef(tab))) return;
    // A permission prompt can outlive the picker, the draft, or the chat.
    if (
      match !== picker() ||
      mine !== revision ||
      id !== state().conversationId ||
      !choices().includes("table")
    )
      return;
    fill("table");
  };
  const Actions: Component<{ close?: (restore: boolean) => void }> = (actions) => (
    <For each={choices()}>
      {(action) => (
        <button
          type="button"
          data-suggestion={action}
          class={actions.close ? "menu-item" : "suggestion"}
          role={actions.close ? "menuitem" : undefined}
          tabindex={actions.close ? -1 : undefined}
          onClick={() => {
            if (composing) return;
            actions.close?.(false);
            setPage(false);
            if (action === "compare") setPicker({ start: -1, query: "", compare });
            else fill(action);
          }}
        >
          <Icon name={action === "compare" ? "tabs" : action === "checklist" ? "list" : "qa"} />
          {msg(`suggest_${action}`)}
        </button>
      )}
    </For>
  );
  // After the menu click the keyboard is here, not on the page.
  createEffect(
    () => state().capturing,
    (capturing, before) => {
      if (before) {
        window.focus();
        input.focus();
      }
      if (!capturing) return;
      const key = (event: KeyboardEvent) => {
        const whole = event.key === "Enter";
        if ((!whole && event.key !== "Escape") || event.isComposing) return;
        const { target } = event;
        if (whole && target instanceof Element && target.closest("[data-cancel-capture]")) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (whole) props.chat.captureAll();
        else props.chat.cancelCapture();
      };
      document.addEventListener("keydown", key, true);
      return () => document.removeEventListener("keydown", key, true);
    },
  );
  // An excerpt can also arrive from the page's context menu, over the open history.
  createEffect(
    () => state().excerpts.length,
    (length, before = 0) => {
      if (length <= before) return;
      setHistory(false);
      input.focus();
    },
  );
  onSettled(() => {
    const outside = (event: PointerEvent) => {
      if (
        picker() &&
        event.target instanceof Element &&
        !event.target.closest("[data-picker],[data-add]")
      )
        setPicker(null);
      if (
        page() &&
        event.target instanceof Element &&
        !event.target.closest("[data-page],[data-page-details]")
      )
        setPage(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || recording.panel() || network() || reading()) return;
      request++;
      setDocumentError(undefined);
      if (viewing()) {
        setViewing(null);
        input.focus();
      } else if (history()) closeHistory();
      else if (page()) {
        setPage(false);
        input.focus();
      } else setFallback(null);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    return () => {
      revision++;
      citation++;
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    };
  });
  return (
    <div class="relative h-dvh overflow-hidden text-sm leading-[1.65]">
      <div
        class="flex h-full min-h-0 flex-col"
        inert={history() || !!viewing() || !!recording.panel() || network() || !!reading()}
      >
        <Show when={recording.live()}>
          {(live) => (
            <aside
              data-record-live
              data-record-switching={live().switching || undefined}
              class="flex items-center gap-2 border-b border-divider bg-raised px-3 py-1 text-xs"
            >
              <span class="run-dot" />
              <div class="min-w-0 flex-1">
                <p class="truncate" title={live().switching ? undefined : live().origin}>
                  {msg("record_live")} · {live().count} ·{" "}
                  {live().switching ? msg("record_switching") : live().origin}
                </p>
                <p class="text-muted">{msg("record_lost")}</p>
              </div>
              <button
                type="button"
                class="btn-ghost shrink-0"
                data-record-discard
                onClick={closeRecording}
              >
                {msg("record_discard")}
              </button>
            </aside>
          )}
        </Show>
        <AgentRecordings chat={props.chat} manual={isRecording()} onTakeOver={recording.takeOver} />
        <RecordingActions value={recording}>
          <MessageList
            chat={props.chat}
            onRecording={showHistory}
            onCite={cite}
            onView={setViewing}
            onDocument={openDocument}
            onNew={() => select()}
            onChangeModel={openMenu}
          >
            <div class="mt-auto grid gap-2.5 pb-1">
              <img
                class="on-light"
                src="/brand/mark.svg"
                width="44"
                height="44"
                alt={msg("app_name")}
              />
              <img
                class="on-dark"
                src="/brand/mark-dark.svg"
                width="44"
                height="44"
                alt={msg("app_name")}
              />
              <h2 class="mt-1 text-[1.0625rem] leading-snug font-semibold">{msg("empty_title")}</h2>
              <p class="text-[0.8125rem] text-muted">{msg("empty_hint")}</p>
              <Show when={canExtract() && !hasMaterials()}>
                <button type="button" class="suggestion" data-extract-article onClick={extract}>
                  <Icon name="page" />
                  {msg("md_reader_title")}
                  <span class="agent-tag ms-auto">{msg("md_reader_extract")}</span>
                </button>
              </Show>
              <Show when={choices().length}>
                <div class="grid gap-0.5">
                  <Actions />
                </div>
              </Show>
            </div>
          </MessageList>
        </RecordingActions>
        <Show when={fallback()?.id === state().conversationId && fallback()?.note}>
          {(note) => (
            <aside
              data-fallback={note().fallback}
              class="mx-3 grid max-h-[25dvh] gap-1 overflow-auto rounded-lg border border-warn p-2 text-xs wrap-anywhere"
            >
              <div class="flex items-center justify-between">
                <p>{msg(fallbackText[note().fallback])}</p>
                <button
                  type="button"
                  class="icon-btn size-6"
                  aria-label={msg("settings_close")}
                  onClick={() => setFallback(null)}
                >
                  <Icon name="close" />
                </button>
              </div>
              <p class="text-muted">{note().excerpt}</p>
            </aside>
          )}
        </Show>
        <Show when={state().videoOffer}>
          <aside data-video-offer class="mx-3 my-1 rounded-lg bg-raised p-2 text-[0.8125rem]">
            <p>{msg(state().parked || busyDraft() ? "video_wait_draft" : "video_park_draft")}</p>
            <div class="mt-1 flex flex-wrap items-center justify-end gap-1">
              <button
                type="button"
                class="btn-ghost"
                data-video-stay
                onClick={() => props.chat.dismissVideo()}
              >
                {msg("video_stay")}
              </button>
              <button
                type="button"
                class="btn-primary"
                data-video-fork
                disabled={state().parked || busyDraft()}
                onClick={() => enterVideo(true)}
              >
                {msg("video_fork")}
              </button>
            </div>
          </aside>
        </Show>
        <Show when={state().parked}>
          <div class="mx-3 flex flex-wrap items-center gap-1 text-xs text-muted">
            <button
              type="button"
              class="btn-ghost"
              data-video-return
              disabled={!!draft() || busyDraft() || !!hasMaterials()}
              onClick={returnDraft}
            >
              <Icon name="history" size={14} /> {msg("video_return")}
            </button>
            <Show when={draft() || hasMaterials()}>{msg("video_finish_draft")}</Show>
          </div>
        </Show>
        <Show when={state().error}>
          {(kind) => (
            <p role="alert" data-error={kind()} class="px-4 text-[0.8125rem] text-error">
              {msg(errorMessage[kind()])}
            </p>
          )}
        </Show>
        <div class="relative shrink-0 px-3 pt-0.5 pb-3">
          <div class="-mx-0.5 mb-1 flex items-center gap-0.5 text-muted">
            <Show when={state().messages.length && choices().length && !offered()}>
              <Popup
                kind="quick"
                label={msg("quick_actions")}
                trigger={<span class="truncate">{msg("quick_actions")}</span>}
                content={(close) => <Actions close={close} />}
              />
            </Show>
            <Show when={single()}>
              <button
                type="button"
                data-summarize
                class="quick-action min-w-0 shrink max-[380px]:px-1.5"
                disabled={state().sending}
                onClick={summarize}
              >
                <Icon name="list" size={14} />
                <span class="truncate">{msg("summarize_page")}</span>
              </button>
            </Show>
            <Show when={canExtract()}>
              <button
                type="button"
                data-extract
                class="quick-action min-w-0 shrink max-[380px]:px-1.5"
                onClick={extract}
                title={msg("md_reader_title")}
              >
                <Icon name="page" size={14} />
                <span class="truncate">{msg("md_extract")}</span>
              </button>
            </Show>
            <Show when={offered()}>
              {(text) => (
                <button
                  type="button"
                  data-add-excerpt
                  class="quick-action min-w-0 shrink border-dashed"
                  onClick={() => props.chat.addSelection()}
                >
                  <Icon name="plus" size={14} />
                  {msg("excerpt_add")}
                  <span class="truncate text-muted">“{text().slice(0, 60)}”</span>
                </button>
              )}
            </Show>
            <button
              type="button"
              data-toggle-settings
              class="icon-btn ml-auto"
              title={msg("settings_open")}
              aria-label={msg("settings_open")}
              onClick={() => {
                setPage(false);
                props.onSettings();
              }}
            >
              <Icon name="settings" size={17} />
            </button>
            <button
              type="button"
              data-history
              ref={historyButton}
              class="icon-btn"
              title={msg("history_title")}
              aria-label={msg("history_title")}
              aria-expanded={history() ? "true" : "false"}
              onClick={() => {
                showHistory();
              }}
            >
              <Icon name="history" size={17} />
            </button>
            <button
              type="button"
              data-new-chat
              class="icon-btn"
              title={msg("new_chat")}
              aria-label={msg("new_chat")}
              onClick={() => select()}
            >
              <Icon name="new" size={17} />
            </button>
          </div>
          <div class="grid grid-cols-1 gap-1 rounded-[14px] border border-input-border bg-input p-2 focus-within:border-focus focus-within:ring-1 focus-within:ring-focus">
            <div class="flex items-start gap-1">
              <PageChips chat={props.chat} refs={refs()} open={page()} setOpen={setPage} />
            </div>
            <Show when={page() && state().includePage}>
              <PageDetails chat={props.chat} onCite={cite} />
            </Show>
            <Show when={(picker()?.start ?? -1) >= 0 && picker()}>
              {(value) => (
                <TabPicker
                  picker={value()}
                  chat={props.chat}
                  count={count()}
                  input={input}
                  actions={actions()}
                  close={closePicker}
                />
              )}
            </Show>
            <RecordingChip
              chat={props.chat}
              review={showHistory}
              reselect={() => showNetwork(true)}
              live={isRecording()}
            />
            <Show when={state().video}>
              {(video) => (
                <VideoContext
                  chat={props.chat}
                  video={video()}
                  recipient={model()?.provider.name ?? ""}
                />
              )}
            </Show>
            <Excerpts chat={props.chat} onCite={cite} />
            <DraftFiles
              chat={props.chat}
              blocked={blocked().map(({ id }) => id)}
              onView={setViewing}
              onDocument={openDocument}
            />
            <textarea
              ref={input}
              rows={2}
              value={draft()}
              class="w-full resize-none border-0 bg-transparent px-1 pt-1 pb-0.5 leading-[1.55] outline-none placeholder:text-muted/85"
              placeholder={placeholder()}
              aria-label={placeholder()}
              onCompositionStart={() => {
                composing = true;
                setPicker(null);
              }}
              onCompositionEnd={() => {
                composing = false;
                detect();
              }}
              onPaste={(event) => {
                const files = [...(event.clipboardData?.files ?? [])];
                if (!files.length) return;
                event.preventDefault();
                addFiles(files);
              }}
              onInput={(event) => {
                benchStall(70);
                edit(event.currentTarget.value);
                if (!composing && !event.isComposing) detect();
              }}
              onKeyDown={(event) => {
                if (composing || event.isComposing || event.keyCode === 229) return;
                if (event.key === "Backspace" && !event.currentTarget.value && !state().sending) {
                  const file = state().files.at(-1);
                  const excerpt = state().excerpts.at(-1);
                  const last = refs().at(-1);
                  if (file) props.chat.removeFiles([file.id]);
                  else if (excerpt) props.chat.removeExcerpt(excerpt.n);
                  else if (state().video) props.chat.removeVideo();
                  else if (state().recording) props.chat.removeRecording();
                  else if (last) props.chat.removeRef(last.tabId);
                  else if (state().includePage) props.chat.setIncludePage(false);
                  return;
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  if (!state().recording) void send(event.currentTarget.value.trim(), mode());
                }
              }}
            />
            <div class="relative flex items-center gap-1.5 text-[0.78125rem]">
              <Show when={picker()?.start === -1 && picker()}>
                {(value) => (
                  <TabPicker
                    picker={value()}
                    chat={props.chat}
                    count={count()}
                    input={input}
                    actions={actions()}
                    close={closePicker}
                  />
                )}
              </Show>
              <div class="flex min-w-0 flex-1 items-center gap-1">
                <button
                  ref={plus}
                  type="button"
                  data-add
                  class="icon-btn size-8 rounded-full aria-expanded:bg-hover motion-safe:[&>svg]:transition-transform aria-expanded:[&>svg]:rotate-45"
                  aria-haspopup="menu"
                  aria-expanded={picker()?.start === -1 ? "true" : "false"}
                  title={msg("add_open")}
                  aria-label={msg("add_open")}
                  disabled={state().sending}
                  onClick={() => {
                    setPage(false);
                    if (picker()?.start === -1) closePicker();
                    else setPicker({ start: -1, query: "" });
                  }}
                >
                  <Icon name="plus" size={20} />
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  accept={ACCEPT}
                  onChange={(event) => {
                    addFiles([...(event.currentTarget.files ?? [])]);
                    event.currentTarget.value = "";
                  }}
                />
                <Show
                  when={isRecording()}
                  fallback={
                    <Popup
                      kind="record"
                      label={recordLabel()}
                      buttonLabel={recordLabel()}
                      title={recordLabel()}
                      controls={(controls) => {
                        sources = controls;
                      }}
                      onOpen={resetMenus}
                      disabled={state().capturing || state().sending || !!recording.panel()}
                      trigger={<RecordIcon />}
                      content={(close) => (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            tabindex={-1}
                            data-record-new
                            class="menu-item gap-3 py-2"
                            onClick={() => {
                              close(false);
                              void recording.open();
                            }}
                          >
                            <Icon name="probe" size={18} />
                            <span class="grid gap-1">
                              {msg("record_open")}
                              <span class="text-xs text-muted">{msg("network_new_hint")}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            tabindex={-1}
                            data-network-open
                            class="menu-item gap-3 py-2"
                            onClick={() => {
                              close(false);
                              showNetwork(true);
                            }}
                          >
                            <Icon name="list" size={18} />
                            <span class="grid gap-1">
                              {msg("network_open")}
                              <span class="text-xs text-muted">{msg("network_hint")}</span>
                            </span>
                          </button>
                        </>
                      )}
                    />
                  }
                >
                  <button
                    type="button"
                    ref={recordButton}
                    data-record
                    class="group relative icon-btn size-8 rounded-full text-error"
                    aria-label={recordLabel()}
                    title={recordLabel()}
                    onClick={recording.stop}
                  >
                    <RecordIcon />
                  </button>
                </Show>
                <ModeMenu
                  mode={mode()}
                  agentLocked={unsupported()}
                  onPick={(next) => {
                    props.chat.setMode(next);
                    input.focus();
                  }}
                />
                <ModelMenu
                  chat={props.chat}
                  onManage={props.onSettings}
                  controls={(controls) => {
                    menu = controls;
                  }}
                />
              </div>
              <Show when={state().capturing}>
                <button
                  type="button"
                  data-cancel-capture
                  class="btn-ghost shrink-0"
                  onClick={() => props.chat.cancelCapture()}
                >
                  {msg("capture_cancel")}
                </button>
              </Show>
              <Show
                when={!stop()}
                fallback={
                  <button
                    type="button"
                    data-stop
                    class="btn-primary send-btn"
                    title={msg("stop")}
                    aria-label={msg("stop")}
                    onClick={() => props.chat.stop()}
                  >
                    <Icon name="stop" />
                  </button>
                }
              >
                <button
                  type="button"
                  data-send
                  class="btn-primary send-btn"
                  title={msg("send")}
                  aria-label={msg("send")}
                  disabled={
                    !draft().trim() ||
                    state().sending ||
                    state().addingFiles ||
                    blocked().length > 0 ||
                    pendingConsent(props.chat) ||
                    noModel()
                  }
                  onClick={() => send(draft().trim(), mode())}
                >
                  <Icon name="send" />
                </button>
              </Show>
            </div>
          </div>
          <FileNotes chat={props.chat} />
          <Switch>
            <Match when={blocked().length}>
              <p data-files-blocked class="mx-1 mt-1.5 text-[0.78125rem] text-warn">
                {blockedText()}{" "}
                <button type="button" class="text-link underline" onClick={openMenu}>
                  {msg("change_model")}
                </button>{" "}
                <button
                  type="button"
                  data-drop-blocked
                  class="text-link underline"
                  onClick={() => props.chat.removeFiles(blocked().map(({ id }) => id))}
                >
                  {msg("files_drop_them")}
                </button>
              </p>
            </Match>
            <Match when={noModel()}>
              <p data-no-model class="mx-1 mt-1.5 text-[0.78125rem] text-muted">
                {msg("no_model")}{" "}
                <button
                  type="button"
                  class="text-link underline underline-offset-2"
                  disabled={connecting()}
                  onClick={() => void connect()}
                >
                  {msg("no_model_open")}
                </button>
              </p>
            </Match>
            <Match when={unsupported()}>
              <p data-no-tools class="mx-1 mt-1.5 text-[0.78125rem] text-muted">
                {msg("no_tools_named", modelName())}{" "}
                <button
                  type="button"
                  class="text-link underline underline-offset-2"
                  onClick={openMenu}
                >
                  {msg("change_model")}
                </button>
              </p>
            </Match>
          </Switch>
        </div>
      </div>
      <Show when={network()}>
        <Loading>
          <NetworkPanel
            chat={props.chat}
            onClose={closeRecording}
            onManual={() => {
              showNetwork(false);
              void recording.open();
            }}
          />
        </Loading>
      </Show>
      <Show when={recording.panel()}>
        {(panel) => (
          <Loading>
            <RecordingPanel
              chat={props.chat}
              state={panel()}
              onStart={recording.start}
              onClose={closeRecording}
            />
          </Loading>
        )}
      </Show>
      <Show when={reading()}>
        {(view) => (
          <div class="absolute inset-0 z-30 bg-surface">
            <Loading>
              <DocumentReader
                file={view().file}
                supplement={view().supplement}
                busy={markdownBusy()}
                canRead={
                  state().access === "granted" &&
                  state().target?.tabId === view().file.page.tabId &&
                  state().target?.url === view().file.page.url
                }
                recipient={props.chat.recordingRecipient()?.label}
                recipientId={props.chat.recordingRecipient()?.recipient}
                onOpen={openDocument}
                onAttach={attach}
                onClose={closeDocument}
                onCite={cite}
                onExtract={extract}
                onProcess={process}
              />
            </Loading>
          </div>
        )}
      </Show>
      <Show when={documentAlert()}>
        {(key) => (
          <aside
            role="alert"
            class="absolute inset-x-3 top-12 z-40 flex items-center gap-2 rounded-lg border border-warn bg-surface p-2 text-xs shadow-lg"
          >
            <p class="min-w-0 flex-1 wrap-anywhere">
              {msg(key())} {fallback()?.note.excerpt}
            </p>
            <button
              class="icon-btn"
              type="button"
              aria-label={msg("settings_close")}
              onClick={() => {
                setDocumentError(undefined);
                setFallback(null);
              }}
            >
              <Icon name="close" />
            </button>
          </aside>
        )}
      </Show>
      <DropZone onFiles={addFiles} />
      <Show when={viewing()}>
        {(image) => (
          <ImageView
            image={image()}
            onClose={() => {
              setViewing(null);
              input.focus();
            }}
          />
        )}
      </Show>
      <Show when={history()}>
        <Loading>
          <HistoryView
            recordingId={recordingId()}
            chat={props.chat}
            onSelect={select}
            onClose={closeHistory}
          />
        </Loading>
      </Show>
    </div>
  );
};
