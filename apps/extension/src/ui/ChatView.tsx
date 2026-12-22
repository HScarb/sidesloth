import type { Citation, Excerpt, Mode, Source } from "@sidesloth/core";
import { displayName, findModel } from "@sidesloth/llm/settings";
import type { Chunk } from "@sidesloth/perception";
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
import { MAX_PAGES } from "../platform/chat-schema";
import { errorMessage } from "./errors";
import { Icon } from "./Icon";
import { type MessageKey, msg } from "./i18n";
import { MessageList } from "./MessageList";
import { type MenuControls, ModelMenu } from "./ModelMenu";
import { ModeMenu } from "./ModeMenu";
import { PageOutline } from "./PageOutline";
import { Initial, mention, type Picker, TabPicker } from "./TabPicker";

const HistoryView = lazy(() => import("./HistoryView"));
const docText: Record<string, MessageKey> = {
  empty: "read_empty",
  navigated: "read_navigated",
  ad: "read_ad",
  "injection-failed": "read_failed",
  timeout: "error_tab_timeout",
  unsupported: "unsupported",
};
type Fallback = Exclude<CitationOutcome, "shown">;
const fallbackText: Record<Fallback["fallback"], MessageKey> = {
  "not-found": "cite_not_found",
  ambiguous: "cite_ambiguous",
  "content-changed": "cite_content_changed",
  "other-page": "cite_other_page",
};

const PageDetails: Component<{ chat: Chat; onCite: (citation: Citation) => void }> = (props) => {
  const state = () => props.chat.state;
  const ready = () => {
    const doc = state().doc;
    return doc.status === "ready" ? doc.snapshot : null;
  };
  const failed = () => {
    const doc = state().doc;
    return doc.status === "failed" ? doc.reason : null;
  };
  const pick = (chunk: Chunk) => {
    const snapshot = ready();
    if (snapshot)
      props.onCite({
        label: 0,
        url: snapshot.doc.url,
        snapshotId: snapshot.doc.snapshotId,
        chunkId: chunk.id,
        anchor: chunk.anchor,
        excerpt: chunk.text.slice(0, 200),
      });
  };
  const statusText = () => {
    const access = state().access;
    return msg(access === "needs-grant" ? "needs_grant" : access);
  };
  return (
    <section
      role="dialog"
      data-page-details
      aria-label={msg("current_tab")}
      class="page-pop absolute inset-x-3 bottom-[calc(100%-36px)] z-10 grid max-h-[62dvh] grid-cols-1 gap-2 overflow-y-auto rounded-xl border border-divider bg-input p-3 text-[0.8125rem] shadow-lg"
    >
      <h3 class="text-sm font-semibold wrap-anywhere">
        {state().target?.title || msg("current_tab")}
      </h3>
      <p class="-mt-1 truncate text-xs text-muted" title={state().target?.url ?? ""}>
        {state().target?.url}
      </p>
      <div class="grid grid-cols-1 gap-2" data-doc={state().doc.status} aria-live="polite">
        <p>{statusText()}</p>
        <Switch>
          <Match
            when={
              state().doc.status === "no-access" ||
              state().access === "needs-grant" ||
              state().access === "denied"
            }
          >
            <Show when={state().target?.url} fallback={<p>{msg("click_toolbar")}</p>}>
              <button
                type="button"
                data-grant
                class="btn-primary justify-self-start py-1"
                onClick={() => props.chat.grant()}
              >
                {msg("grant_site")}
              </button>
            </Show>
          </Match>
          <Match when={state().doc.status === "reading"}>
            <p>{msg("reading")}</p>
          </Match>
          <Match when={ready()}>
            {(snapshot) => (
              <>
                <p>{msg("read_done", String(snapshot().doc.chunks.length))}</p>
                <Show when={snapshot().doc.truncated}>
                  <p>{msg("read_truncated")}</p>
                </Show>
                <PageOutline chunks={snapshot().doc.chunks} onPick={pick} />
              </>
            )}
          </Match>
          <Match when={state().access === "granted"}>
            <Show when={failed()}>
              {(reason) => <p>{msg(docText[reason()] ?? "read_failed")}</p>}
            </Show>
            <button
              type="button"
              class="btn-secondary justify-self-start py-1"
              onClick={() => props.chat.read()}
            >
              {msg("read_page")}
            </button>
          </Match>
        </Switch>
      </div>
    </section>
  );
};

export const ChatView: Component<{ chat: Chat; onSettings: () => void }> = (props) => {
  const state = () => props.chat.state;
  let input!: HTMLTextAreaElement;
  let historyButton!: HTMLButtonElement;
  const [history, setHistory] = createSignal(false);
  const [page, setPage] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [picker, setPicker] = createSignal<Picker | null>(null);
  let composing = false;
  const refs = createMemo(() => state().refs.filter((ref) => ref.tabId !== state().target?.tabId));
  const count = () => refs().length + Number(state().includePage);
  const single = () => state().includePage && !refs().length && !state().excerpts.length;
  /** The page's selection, until it is added; removing or sending it offers it again. */
  const offered = createMemo(() => {
    const text = state().selection?.text;
    const tabId = state().target?.tabId;
    return state().excerpts.some((e) => e.tabId === tabId && e.text === text) ? undefined : text;
  });
  const [fallback, setFallback] = createSignal<{ id: string | null; note: Fallback } | null>(null);
  let menu: MenuControls | undefined;
  const openMenu = () => menu?.open(false);
  const model = () => {
    const read = props.chat.models();
    return read.status === "ok" ? findModel(read.settings, read.choice.selected) : null;
  };
  let revision = 0;
  let citation = 0;
  const edit = (text: string) => {
    revision++;
    setDraft(text);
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
    setPicker(null);
    input.focus();
  };
  const select = (id?: string) => {
    setHistory(false);
    setPage(false);
    setPicker(null);
    setFallback(null);
    citation++;
    edit("");
    if (id) void props.chat.selectConversation(id);
    else void props.chat.newConversation();
    onSettled(() => {
      input.focus();
    });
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
  const title = () => state().target?.title || state().target?.url || msg("current_tab");
  const pageLabel = () => {
    if (needsGrant()) return msg("page_permission");
    if (state().access === "checking") return msg("page_checking");
    if (state().access === "unsupported") return msg("page_unavailable");
    return msg(state().doc.status === "ready" ? "page_ready" : "page_available");
  };
  const unsupported = () => state().toolSupport === false;
  const mode = () => (unsupported() ? "qa" : state().mode);
  const placeholder = () => {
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
  const noModel = () => !model();
  const modelName = () => {
    const found = model();
    return found ? displayName(found.model) : "";
  };
  const stop = () => running() || (status() === "waiting" && !draft().trim());
  const canSend = (selection: Mode) => {
    if (running() || state().sending) return false;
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
  const summarize = () => {
    if (single() && canSend("qa")) void props.chat.summarize();
  };
  const send = async (text: string, selection: Mode) => {
    if (!text || !canSend(selection)) return;
    setPicker(null);
    const mine = revision;
    // A late receipt must not clear text typed since the click, even if identical.
    if ((await props.chat.ask(text, selection)) && mine === revision) edit("");
  };
  const suggest = (selection: Mode) => {
    const text = msg(selection === "agent" ? "suggest_agent" : "suggest_question");
    props.chat.setMode(selection);
    edit(text);
    void send(text, selection);
  };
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
        !event.target.closest("[data-picker],[data-add-tab]")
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
      if (event.key !== "Escape") return;
      if (history()) closeHistory();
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
      <div class="flex h-full min-h-0 flex-col" inert={history()}>
        <MessageList
          chat={props.chat}
          onCite={cite}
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
            <div class="mt-1 grid gap-0.5">
              <Show when={single()}>
                <button
                  type="button"
                  data-suggestion="summary"
                  class="suggestion"
                  disabled={!state().includePage || state().sending}
                  onClick={summarize}
                >
                  <Icon name="list" />
                  {msg("summarize_page")}
                </button>
              </Show>
              <button
                type="button"
                data-suggestion="qa"
                class="suggestion"
                disabled={!state().includePage || state().sending}
                onClick={() => suggest("qa")}
              >
                <Icon name="qa" />
                {msg("suggest_question")}
              </button>
              <button
                type="button"
                data-suggestion="agent"
                class="suggestion"
                disabled={unsupported() || state().sending}
                onClick={() => suggest("agent")}
              >
                <Icon name="agent" />
                {msg("suggest_agent")}
                <span class="agent-tag ml-auto">{msg("mode_agent")}</span>
              </button>
            </div>
          </div>
        </MessageList>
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
        <Show when={state().error}>
          {(kind) => (
            <p role="alert" data-error={kind()} class="px-4 text-[0.8125rem] text-error">
              {msg(errorMessage[kind()])}
            </p>
          )}
        </Show>
        <div class="relative shrink-0 px-3 pt-0.5 pb-3">
          <div class="-mx-0.5 mb-1 flex items-center gap-0.5 text-muted">
            <Show when={single() && !stop()}>
              <button
                type="button"
                data-summarize
                class="quick-action"
                disabled={state().sending}
                onClick={summarize}
              >
                <Icon name="list" size={14} />
                {msg("summarize_page")}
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
                setPage(false);
                setHistory(true);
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
              <div class="flex max-h-14 min-w-0 flex-wrap gap-1 overflow-y-auto">
                <Show
                  when={state().includePage}
                  fallback={
                    <button
                      type="button"
                      data-attach
                      disabled={state().refs.length >= MAX_PAGES || state().sending}
                      class="page-chip gap-1 border-dashed px-2 text-muted hover:bg-hover"
                      onClick={() => props.chat.setIncludePage(true)}
                    >
                      <Icon name="plus" size={12} />
                      <span class="truncate">{msg("page_attach", title())}</span>
                    </button>
                  }
                >
                  <div class="page-chip bg-raised">
                    <button
                      type="button"
                      data-page
                      class="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pr-1 pl-2 hover:bg-hover"
                      aria-expanded={page() ? "true" : "false"}
                      title={title()}
                      onClick={() => setPage(!page())}
                    >
                      <Initial url={state().target?.url ?? ""} />
                      <span data-page-title class="truncate">
                        {title()}
                      </span>
                      <span
                        data-access={state().access}
                        class={["shrink-0 text-muted", { "font-medium text-link": needsGrant() }]}
                      >
                        {pageLabel()}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-detach
                      disabled={state().sending}
                      class="grid h-full w-6 shrink-0 place-items-center rounded-r-md border-l border-divider text-muted hover:bg-hover"
                      title={msg("page_detach")}
                      aria-label={msg("page_detach")}
                      onClick={() => {
                        setPage(false);
                        props.chat.setIncludePage(false);
                      }}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                </Show>
                <For each={refs()}>
                  {(ref) => (
                    <div data-ref={ref.tabId} class="page-chip max-w-[min(190px,100%)] bg-raised">
                      <button
                        type="button"
                        class="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pr-1 pl-2 hover:bg-hover"
                        title={ref.url}
                        onClick={() => props.chat.activateRef(ref.tabId)}
                      >
                        <Initial url={ref.url} />
                        <span class="truncate">{ref.title || ref.url}</span>
                        <Show when={!ref.loaded}>
                          <span class="shrink-0 text-muted">{msg("tabs_load")}</span>
                        </Show>
                        <Show when={ref.access === "unsupported"}>
                          <span class="shrink-0 text-muted">{msg("tabs_unsupported")}</span>
                        </Show>
                      </button>
                      <Show when={ref.access === "needs-grant"}>
                        <button
                          type="button"
                          class="shrink-0 px-1 text-link"
                          onClick={() => props.chat.grantRef(ref)}
                        >
                          {msg("tabs_grant")}
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="grid h-full w-6 shrink-0 place-items-center rounded-r-md border-l border-divider text-muted hover:bg-hover"
                        aria-label={msg("tabs_remove")}
                        disabled={state().sending}
                        onClick={() => props.chat.removeRef(ref.tabId)}
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </div>
                  )}
                </For>
              </div>
              <button
                type="button"
                data-add-tab
                class="icon-btn size-[26px] shrink-0 rounded-md border border-dashed border-divider text-muted"
                aria-haspopup="menu"
                aria-expanded={picker() ? "true" : "false"}
                title={msg("tabs_add")}
                aria-label={msg("tabs_add")}
                disabled={state().sending}
                onClick={() => {
                  setPage(false);
                  if (picker()?.start === -1) closePicker();
                  else setPicker({ start: -1, query: "" });
                }}
              >
                <Icon name="plus" size={14} />
              </button>
            </div>
            <Show when={page() && state().includePage}>
              <PageDetails chat={props.chat} onCite={cite} />
            </Show>
            <Show when={picker()}>
              {(value) => (
                <TabPicker
                  picker={value()}
                  chat={props.chat}
                  count={count()}
                  input={input}
                  close={closePicker}
                />
              )}
            </Show>
            <Show when={state().excerpts.length}>
              <ul class="grid max-h-[5.375rem] grid-cols-1 gap-1 overflow-y-auto">
                <For each={state().excerpts}>
                  {(excerpt) => (
                    <li data-excerpt={excerpt.n} class="page-chip shrink-0 bg-raised">
                      <button
                        type="button"
                        class="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-l-md pr-1 pl-2 text-start hover:bg-hover"
                        title={excerpt.text}
                        onClick={() => cite(excerpt)}
                      >
                        <span class="shrink-0 text-muted">
                          {msg("excerpt_label", String(excerpt.n))}
                        </span>
                        <span class="min-w-0 flex-1 truncate">{excerpt.text}</span>
                        <Show when={excerpt.tabId !== state().target?.tabId}>
                          <span class="max-w-[35%] shrink-0 truncate text-muted">
                            {excerpt.title || excerpt.url}
                          </span>
                        </Show>
                      </button>
                      <button
                        type="button"
                        class="grid h-full w-6 shrink-0 place-items-center rounded-r-md border-l border-divider text-muted hover:bg-hover"
                        aria-label={msg("excerpt_remove", String(excerpt.n))}
                        disabled={state().sending}
                        onClick={() => props.chat.removeExcerpt(excerpt.n)}
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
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
              onInput={(event) => {
                benchStall(70);
                edit(event.currentTarget.value);
                if (!composing && !event.isComposing) detect();
              }}
              onKeyDown={(event) => {
                if (composing || event.isComposing || event.keyCode === 229) return;
                if (event.key === "Backspace" && !event.currentTarget.value && !state().sending) {
                  const excerpt = state().excerpts.at(-1);
                  const last = refs().at(-1);
                  if (excerpt) props.chat.removeExcerpt(excerpt.n);
                  else if (last) props.chat.removeRef(last.tabId);
                  else if (state().includePage) props.chat.setIncludePage(false);
                  return;
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send(event.currentTarget.value.trim(), mode());
                }
              }}
            />
            <div class="flex items-center gap-1.5 text-[0.78125rem]">
              <div class="flex min-w-0 flex-1 items-center gap-1">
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
                  disabled={!draft().trim() || state().sending || noModel()}
                  onClick={() => send(draft().trim(), mode())}
                >
                  <Icon name="send" />
                </button>
              </Show>
            </div>
          </div>
          <Switch>
            <Match when={noModel()}>
              <p data-no-model class="mx-1 mt-1.5 text-[0.78125rem] text-muted">
                {msg("no_model")}{" "}
                <button
                  type="button"
                  class="text-link underline underline-offset-2"
                  onClick={() => props.onSettings()}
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
      <Show when={history()}>
        <Loading>
          <HistoryView chat={props.chat} onSelect={select} onClose={closeHistory} />
        </Loading>
      </Show>
    </div>
  );
};
