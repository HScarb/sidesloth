import type { Citation } from "@sidesloth/core";
import type { Chunk } from "@sidesloth/perception";
import { type Component, createSignal, For, lazy, Match, Show, Suspense, Switch } from "solid-js";
import { benchStall } from "../bench-faults";
import type { Chat } from "../chat/chat";
import type { CitationOutcome, Message } from "../chat/types";
import { errorMessage } from "./errors";
import { type MessageKey, msg } from "./i18n";
import { PageOutline } from "./PageOutline";

const Markdown = lazy(() => import("./markdown"));

const VISIBLE = 50;

const docText: Record<string, MessageKey> = {
  empty: "read_empty",
  navigated: "read_navigated",
  "injection-failed": "read_failed",
  unsupported: "unsupported",
};

const fallbackText: Record<Exclude<CitationOutcome, "shown">["fallback"], MessageKey> = {
  "not-found": "cite_not_found",
  ambiguous: "cite_ambiguous",
  "content-changed": "cite_content_changed",
  "other-page": "cite_other_page",
};

const secondary =
  "rounded-lg border border-teal-800 px-3 py-2 text-teal-900 hover:bg-teal-50 disabled:opacity-50 dark:text-teal-200 dark:hover:bg-teal-950";

/** The page header: what is open, whether sidesloth may read it, and its sections. */
export const PageStatus: Component<{ chat: Chat; onFallback: (f: Fallback) => void }> = (props) => {
  const state = () => props.chat.state;
  const ready = () => {
    const doc = state().doc;
    return doc.status === "ready" ? doc.snapshot : null;
  };
  const failed = () => {
    const doc = state().doc;
    return doc.status === "failed" ? doc.reason : null;
  };
  const pick = async (chunk: Chunk) => {
    const snapshot = ready();
    if (!snapshot) return;
    const outcome = await props.chat.openCitation({
      label: 0,
      url: snapshot.doc.url,
      snapshotId: snapshot.doc.snapshotId,
      chunkId: chunk.id,
      anchor: chunk.anchor,
      excerpt: chunk.text.slice(0, 200),
    });
    props.onFallback(outcome === "shown" ? null : outcome);
  };
  const statusText = () => {
    const access = state().access;
    return msg(access === "needs-grant" ? "needs_grant" : access);
  };
  return (
    <section class="grid gap-2 text-sm" aria-live="polite">
      <h2 class="line-clamp-2 font-medium wrap-anywhere">
        {state().target?.title || msg("current_tab")}
      </h2>
      <Show when={state().target?.url}>
        {(url) => <p class="truncate text-stone-500">{url()}</p>}
      </Show>
      <p data-access={state().access}>{statusText()}</p>
      <div class="grid gap-2" data-doc={state().doc.status}>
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
                class="justify-self-start rounded-lg bg-teal-800 px-3 py-2 text-white hover:bg-teal-700"
                onClick={() => props.chat.read()}
              >
                {msg("grant_site")}
              </button>
            </Show>
          </Match>
          <Match when={state().doc.status === "reading"}>
            <p>{msg("reading")}</p>
          </Match>
          <Match when={failed()}>
            {(reason) => <p>{msg(docText[reason()] ?? "read_failed")}</p>}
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
          <Match when={state().access === "granted" && state().doc.status === "idle"}>
            <button
              type="button"
              class={`${secondary} justify-self-start`}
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

export type Fallback = Exclude<CitationOutcome, "shown"> | null;

const AssistantMessage: Component<{
  message: Message;
  chat: Chat;
  onFallback: (f: Fallback) => void;
}> = (props) => {
  const known = (label: number) => props.message.citations.some((c) => c.label === label);
  const cite = async (label: number) => {
    const citation = props.message.citations.find((c: Citation) => c.label === label);
    if (!citation) return;
    const outcome = await props.chat.openCitation(citation);
    props.onFallback(outcome === "shown" ? null : outcome);
  };
  return (
    <div data-message={props.message.status} class="text-sm leading-relaxed wrap-anywhere">
      <Suspense fallback={<p class="whitespace-pre-wrap">{props.message.text}</p>}>
        <Markdown text={props.message.text} ctx={{ cite, known }} />
      </Suspense>
      <Show when={props.message.status === "stopped"}>
        <p class="text-xs text-stone-500">{msg("message_stopped")}</p>
      </Show>
      <Show when={props.message.error}>
        {(kind) => (
          <p class="text-xs text-red-700 dark:text-red-400">{msg(errorMessage[kind()])}</p>
        )}
      </Show>
    </div>
  );
};

/** The conversation. Off-screen messages skip layout via content-visibility; older ones load on demand. */
export const MessageList: Component<{ chat: Chat; onFallback: (f: Fallback) => void }> = (
  props,
) => {
  const [limit, setLimit] = createSignal(VISIBLE);
  const messages = () => props.chat.state.messages;
  const shown = () => messages().slice(-limit());
  return (
    <div class="grid gap-3" data-messages>
      <Show when={messages().length > shown().length}>
        <button
          type="button"
          class={`${secondary} justify-self-center text-xs`}
          onClick={() => setLimit(limit() + VISIBLE)}
        >
          {msg("load_earlier")}
        </button>
      </Show>
      <For each={shown()}>
        {(message) => (
          <article
            class="[content-visibility:auto] [contain-intrinsic-size:auto_6rem]"
            data-role={message.role}
          >
            <Show
              when={message.role === "assistant"}
              fallback={
                <p class="justify-self-end rounded-xl bg-stone-100 px-3 py-2 text-sm whitespace-pre-wrap dark:bg-stone-800">
                  {message.text}
                </p>
              }
            >
              <AssistantMessage message={message} chat={props.chat} onFallback={props.onFallback} />
            </Show>
          </article>
        )}
      </For>
    </div>
  );
};

export const FallbackNote: Component<{ fallback: Fallback }> = (props) => (
  <Show when={props.fallback}>
    {(note) => (
      <aside
        class="grid gap-1 rounded-lg border border-amber-400 p-2 text-xs"
        data-fallback={note().fallback}
      >
        <p class="font-medium">{msg(fallbackText[note().fallback])}</p>
        <p class="text-stone-600 dark:text-stone-400">{note().excerpt}</p>
      </aside>
    )}
  </Show>
);

/** The question box with summarize, send and stop. */
export const Composer: Component<{ chat: Chat }> = (props) => {
  const [question, setQuestion] = createSignal("");
  const streaming = () => props.chat.state.streaming;
  const send = () => {
    const text = question().trim();
    if (!text || streaming()) return;
    setQuestion("");
    void props.chat.ask(text);
  };
  return (
    <div class="grid gap-2 text-sm">
      <Show when={props.chat.state.error}>
        {(kind) => (
          <p role="alert" data-error={kind()} class="text-red-700 dark:text-red-400">
            {msg(errorMessage[kind()])}
          </p>
        )}
      </Show>
      <Show when={streaming()?.progress}>
        {(progress) => (
          <p class="text-stone-500">
            {msg("summary_progress", String(progress().done), String(progress().total))}
          </p>
        )}
      </Show>
      <label class="grid gap-2 font-medium">
        {msg("question_label")}
        <textarea
          rows={3}
          value={question()}
          class="resize-none rounded-xl border border-stone-400 p-3 font-normal outline-teal-600"
          onInput={(e) => {
            benchStall(70);
            setQuestion(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
      </label>
      <div class="flex flex-wrap gap-2">
        <Show
          when={streaming()}
          fallback={
            <>
              <button
                type="button"
                data-summarize
                class={secondary}
                onClick={() => props.chat.summarize()}
              >
                {msg("summarize_page")}
              </button>
              <button
                type="button"
                data-send
                class="rounded-lg bg-teal-800 px-3 py-2 text-white hover:bg-teal-700 disabled:opacity-50"
                disabled={!question().trim()}
                onClick={send}
              >
                {msg("send")}
              </button>
            </>
          }
        >
          <button type="button" data-stop class={secondary} onClick={() => props.chat.stop()}>
            {msg("stop")}
          </button>
        </Show>
      </div>
    </div>
  );
};
