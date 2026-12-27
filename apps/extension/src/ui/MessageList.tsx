import type {
  ChatMessage,
  Excerpt,
  MarkdownRef,
  MarkdownTask,
  Source,
  TurnState,
} from "@sidesloth/core";
import { clock } from "@sidesloth/core/video";
import type { CallRecord } from "@sidesloth/llm";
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
  type ParentComponent,
  Show,
  Switch,
} from "solid-js";
import type { Chat } from "../chat/chat";
import { errorDetail, errorMessage, finishDetail } from "./errors";
import { type OnDocument, SentFile, type Viewed } from "./Files";
import { Icon } from "./Icon";
import { type MessageKey, msg } from "./i18n";
import { Reasoning } from "./work/Reasoning";
import { Copy } from "./work/Steps";
import { Work } from "./work/Work.tsx";
import { workOf } from "./work/work";

const Markdown = lazy(() => import("./markdown"));

type Actions = {
  chat: Chat;
  onCite: (source: Source | Excerpt) => void;
  onView: (image: Viewed) => void;
  onNew: () => void;
  onRecording?: (id: string) => void;
  onDocument?: OnDocument;
  /** Opens the model menu: the answer needed tool calls the model does not make. */
  onChangeModel: () => void;
};
const textOf = (message: ChatMessage) =>
  message.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n\n");

const RecordingLink: Component<Pick<Actions, "chat" | "onRecording"> & { id: string }> = (
  props,
) => {
  const [status, setStatus] = createSignal<"available" | "deleted" | "failed">();
  createEffect(
    () => ({ id: props.id, version: props.chat.state.recordingsVersion }),
    ({ id }) => {
      let current = true;
      // A reference never needs the timeline until the user follows its link.
      void props.chat.recordingStore.recordingRow(id).then(
        (row) => {
          if (current) setStatus(row ? "available" : "deleted");
        },
        () => {
          if (current) setStatus("failed");
        },
      );
      return () => {
        current = false;
      };
    },
  );
  return (
    <Switch>
      <Match when={status() === "available"}>
        <button
          type="button"
          class="btn-ghost inline-flex items-center gap-1 self-start text-xs"
          data-sent-recording={props.id}
          onClick={() => props.onRecording?.(props.id)}
        >
          <Icon name="probe" size={14} />
          {msg("history_recording_open")}
        </button>
      </Match>
      <Match when={status()}>
        <span class="text-xs text-muted">
          {msg(status() === "deleted" ? "history_recording_deleted" : "history_recording_error")}
        </span>
      </Match>
    </Switch>
  );
};

const UserMessage: Component<
  Pick<Actions, "chat" | "onCite" | "onView" | "onDocument"> & { message: ChatMessage }
> = (props) => {
  const pages = createMemo(() =>
    props.message.parts.flatMap((part) => (part.type === "data-page" ? [part.data] : [])),
  );
  const excerpts = createMemo(() =>
    props.message.parts.flatMap((part) => (part.type === "data-excerpt" ? [part.data] : [])),
  );
  const files = createMemo(() =>
    props.message.parts.flatMap((part) => (part.type === "data-file" ? [part.data] : [])),
  );
  const video = () =>
    "windowId" in props.message.metadata ? props.message.metadata.video : undefined;
  const agent = () => props.message.metadata.mode === "agent";
  return (
    <div class="ml-auto flex max-w-[86%] flex-col items-end gap-1">
      <Show when={pages().length || agent()}>
        <div class="flex max-w-full flex-wrap justify-end gap-1.5 text-xs text-muted">
          <For each={pages()}>
            {(ref) => (
              <span class="inline-flex min-w-0 items-center gap-1" title={ref.url}>
                <Icon name="page" size={12} />
                <span class="truncate">{ref.title || ref.url}</span>
              </span>
            )}
          </For>
          <Show when={agent()}>
            <span class="agent-tag">
              <Icon name="agent" size={12} />
              {msg("mode_agent")}
            </span>
          </Show>
        </div>
      </Show>
      <Show when={video()}>
        {(ref) => (
          <span class="text-xs text-muted" data-sent-video title={ref().key}>
            {ref().start === undefined
              ? msg("video_title")
              : `${msg("video_tab_chapters")} · ${clock(ref().start ?? 0)}`}
          </span>
        )}
      </Show>
      <Show when={files().length}>
        <div class="flex max-w-full flex-wrap justify-end gap-1.5">
          <For each={files()}>
            {(file) => (
              <SentFile
                file={file}
                chat={props.chat}
                onView={props.onView}
                onDocument={props.onDocument}
              />
            )}
          </For>
        </div>
      </Show>
      <For each={excerpts()}>
        {(excerpt) => (
          <button
            type="button"
            data-sent-excerpt={excerpt.n}
            class="line-clamp-2 max-w-full border-l-2 border-divider pl-2 text-start text-xs text-muted hover:text-ink"
            title={excerpt.title || excerpt.url}
            onClick={() => props.onCite(excerpt)}
          >
            {msg("excerpt_label", String(excerpt.n))} {excerpt.text}
          </button>
        )}
      </For>
      <p class="rounded-[14px] bg-bubble px-3 py-[7px] whitespace-pre-wrap text-on-bubble">
        {textOf(props.message)}
      </p>
    </div>
  );
};

const DocumentResult: Component<{
  file: MarkdownRef;
  model: string;
  onDocument?: OnDocument;
}> = (props) => (
  <div data-document-result class="flex flex-col gap-2">
    <p>
      {msg(`md_result_${props.file.kind}`, String(props.file.sections), String(props.file.chars))}
      <Show when={props.file.partial}>
        {(reason) => (
          <span class="block text-[0.8125rem] text-muted">{msg(`md_result_${reason()}`)}</span>
        )}
      </Show>
    </p>
    <div class="flex items-center gap-1.5 rounded-[10px] border border-divider p-1 pr-2">
      <button
        type="button"
        data-document-open
        class="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-2 text-start text-sm hover:bg-hover"
        title={msg("files_view", props.file.name)}
        onClick={() => props.onDocument?.(props.file.id)}
      >
        <Icon name="page" size={20} />
        <span class="wrap-anywhere underline decoration-muted underline-offset-4">
          {props.file.name}
        </span>
      </button>
      <button
        type="button"
        data-document-attach
        class="btn-ghost inline-flex shrink-0 items-center gap-1 bg-raised text-[0.8125rem]"
        onClick={() => props.onDocument?.(props.file.id, "attach")}
      >
        <Icon name="plus" size={14} />
        {msg("md_result_attach")}
      </button>
    </div>
    <Show when={props.file.partial === "folded" && props.file.kind !== "digest"}>
      <button
        type="button"
        data-document-supplement
        class="btn-secondary inline-flex items-center gap-1.5 self-start py-1.5 text-[0.8125rem]"
        onClick={() => props.onDocument?.(props.file.id, "supplement")}
      >
        <Icon name="agent" size={14} />
        {msg("md_result_ask_supplement")}
      </button>
    </Show>
    <Show when={props.file.kind !== "extract" && props.model}>
      <span class="text-xs text-muted">{props.model}</span>
    </Show>
  </div>
);

type Failed = Extract<TurnState, { status: "failed" }>;
const pageErrors: Record<NonNullable<Failed["pageError"]>, MessageKey> = {
  ad: "read_ad",
  changed: "error_page_changed",
  timeout: "error_tab_timeout",
  "no-access": "needs_grant",
  empty: "read_empty",
  "injection-failed": "read_failed",
};
type Finish = Pick<CallRecord, "finish" | "usage"> | undefined;
function failure(turn: Failed, call: Finish, task?: MarkdownTask): MessageKey {
  switch (turn.kind) {
    case "cut-off":
      return call?.finish === "content-filter" ? "answer_filtered" : "answer_cut_off";
    case "full":
      return "answer_full";
    case "steps":
      return "answer_steps";
    case "stuck":
      return "answer_stuck";
    case "no-tools":
      return "no_tools";
    case "error":
      if (task === "supplement" && turn.pageError === "empty") return "md_result_unchanged";
      if (turn.pageError) return pageErrors[turn.pageError];
      return turn.error ? errorMessage[turn.error.kind] : "answer_empty";
  }
}

function detailOf(turn: Failed, call: Finish): string {
  if (turn.kind === "cut-off") return call ? finishDetail(call) : "";
  return turn.kind === "error" && !turn.pageError && turn.error ? errorDetail(turn.error) : "";
}

const Answer: Component<
  Actions & {
    message: ChatMessage;
    last: boolean;
    summary: boolean;
    turn: TurnState;
    model: string;
    now: number;
    task?: MarkdownTask;
  }
> = (props) => {
  const agent = () => props.message.metadata.mode === "agent";
  const work = createMemo(() => workOf(props.message.parts, props.turn.status));
  const text = createMemo(() => (agent() ? (work().final?.text ?? "") : textOf(props.message)));
  const failed = () => (props.turn.status === "failed" ? props.turn : null);
  /** What else may have caused the error, when images or PDFs went along. */
  const mediaHint = (): MessageKey | null => {
    const kind = failed()?.error?.kind;
    if (kind !== "bad-request" && kind !== "timeout") return null;
    const { messages } = props.chat.state;
    const before = messages.slice(
      0,
      messages.findIndex((m) => m.id === props.message.id),
    );
    const media = before.some((m) =>
      m.parts.some((part) => part.type === "data-file" && part.data.kind !== "text"),
    );
    if (!media) return null;
    return kind === "timeout" ? "files_maybe_slow" : "files_maybe_unsupported";
  };
  const lastCall = () => {
    const meta = props.message.metadata;
    return "calls" in meta ? meta.calls.at(-1) : undefined;
  };
  const interrupted = () => props.turn.status === "interrupted";
  const runningLabel = () => {
    if (props.task) return msg(`md_result_running_${props.task}`);
    const progress = props.last && props.chat.state.streaming?.progress;
    return progress
      ? msg("summary_progress", String(progress.done), String(progress.total))
      : msg("answer_running");
  };
  const thought = createMemo(() => {
    if (props.task) return;
    const part = props.message.parts.find((part) => part.type === "reasoning");
    return part && /\S/.test(part.text) ? part : undefined;
  });
  const thinking = () =>
    props.last && props.turn.status === "running" && thought()?.state === "streaming";
  const thoughtMs = () => {
    const meta = props.message.metadata;
    return "turn" in meta ? meta.work?.thoughts[0] : undefined;
  };
  const sources = createMemo(() => {
    const lookup = new Map<number, Source>();
    for (const part of props.message.parts) {
      if (part.type === "data-sources")
        for (const source of part.data) lookup.set(source.label, source);
    }
    return lookup;
  });
  const ctx = {
    known: (label: number) => sources().has(label),
    cite: (label: number) => {
      const source = sources().get(label);
      if (source) props.onCite(source);
    },
    other: (label: number) => sources().get(label)?.tabId !== props.chat.state.target?.tabId,
    /** What the button shows: a number, or the moment in a video. */
    text: (label: number) => {
      const time = sources().get(label)?.time;
      return time ? clock(time.start) : String(label);
    },
    title: (label: number) => {
      const source = sources().get(label);
      return msg(
        ctx.other(label) ? "cite_switch" : "cite_page",
        ctx.text(label),
        source?.title || source?.url || "",
      );
    },
  };
  const Body: Component<{ text: string }> = (body) => (
    <div
      class={[
        "min-w-0 [&>:first-child]:mt-0 [&>:last-child]:mb-0",
        { "summary-body": props.summary && !agent() },
      ]}
    >
      <Loading fallback={<p class="whitespace-pre-wrap">{body.text}</p>}>
        <Markdown text={body.text} ctx={ctx} />
      </Loading>
    </div>
  );
  return (
    <div data-message={props.turn.status} class="flex flex-col gap-2.5">
      <Show
        when={agent()}
        fallback={
          <>
            <Show when={thought()}>
              {(part) => <Reasoning text={part().text} active={thinking()} ms={thoughtMs()} />}
            </Show>
            <Show when={props.turn.status === "running" && !thinking()}>
              <div class="flex items-center gap-2 text-[0.8125rem] text-muted">
                <span class="run-dot" />
                {runningLabel()}
              </div>
            </Show>
            <Show when={text()}>
              <Body text={text()} />
            </Show>
          </>
        }
      >
        <Work
          body={Body}
          now={props.now}
          work={work()}
          message={props.message}
          chat={props.chat}
          status={props.turn.status}
          last={props.last}
        />
      </Show>
      <For each={props.turn.skippedPages}>
        {(page) => (
          <p class="text-xs text-warn">
            {msg("page_skipped", page.title, msg(pageErrors[page.error]))}
          </p>
        )}
      </For>
      <Switch>
        <Match
          when={
            props.turn.status === "done" &&
            props.task &&
            props.message.parts.find((part) => part.type === "data-markdown")
          }
        >
          {(part) => (
            <DocumentResult file={part().data} model={props.model} onDocument={props.onDocument} />
          )}
        </Match>
        <Match when={props.turn.status === "done" && text()}>
          <Copy text={text()} model={props.model} />
        </Match>
        <Match when={props.turn.status === "stopped"}>
          <p class="flex items-center gap-1.5 text-[0.78125rem] text-muted">
            <Icon name="stop" size={12} />
            {msg("message_stopped")}
          </p>
        </Match>
        <Match when={interrupted() || failed()}>
          <div class="flex items-start gap-2.5 rounded-xl border border-divider p-3">
            <span class={["mt-1 text-muted", { "text-warn": !!failed() }]}>
              <Icon name={failed() ? "alert" : "pause"} />
            </span>
            <div class="grid gap-1">
              <Show when={failed()} fallback={<p>{msg("answer_interrupted")}</p>}>
                {(turn) => (
                  <>
                    <p data-error={turn().pageError ?? turn().error?.kind ?? turn().kind}>
                      {msg(failure(turn(), lastCall(), props.task))}
                    </p>
                    <Show when={detailOf(turn(), lastCall())}>
                      {(detail) => (
                        <p class="text-[0.78125rem] break-words text-muted">{detail()}</p>
                      )}
                    </Show>
                    <Show when={mediaHint()}>
                      {(hint) => (
                        <p data-media-hint class="text-[0.78125rem] text-muted">
                          {msg(hint())}
                        </p>
                      )}
                    </Show>
                  </>
                )}
              </Show>
              <Show when={interrupted() && agent()}>
                <p class="text-[0.78125rem] text-muted">{msg("answer_continue_hint")}</p>
              </Show>
              <Show when={props.last}>
                <Switch>
                  <Match when={interrupted() || failed()?.kind === "steps"}>
                    <button
                      type="button"
                      data-resume
                      class="btn-primary mt-1.5 justify-self-start py-1.5 text-[0.8125rem]"
                      onClick={() => props.chat.resume(props.message.id)}
                    >
                      {msg(agent() ? "continue_answer" : "regenerate")}
                    </button>
                  </Match>
                  <Match when={failed()?.kind === "full"}>
                    <p class="text-[0.78125rem] text-muted">{msg("answer_full_hint")}</p>
                    <button
                      type="button"
                      class="btn-primary mt-1.5 justify-self-start py-1.5 text-[0.8125rem]"
                      onClick={() => props.onNew()}
                    >
                      {msg("new_chat")}
                    </button>
                  </Match>
                  <Match when={failed()?.kind === "no-tools"}>
                    <button
                      type="button"
                      class="justify-self-start text-link underline"
                      onClick={() => props.onChangeModel()}
                    >
                      {msg("change_model")}
                    </button>
                  </Match>
                </Switch>
              </Show>
            </div>
          </div>
        </Match>
      </Switch>
    </div>
  );
};

export const MessageList: ParentComponent<Actions> = (props) => {
  let viewport!: HTMLDivElement;
  let list!: HTMLDivElement;
  let follow = true;
  const messages = () => props.chat.state.messages;
  const last = createMemo(() => messages().at(-1)?.id);
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => {
      const meta = messages().at(-1)?.metadata;
      return meta?.mode === "agent" && "turn" in meta && meta.turn.status === "running"
        ? meta.runId
        : null;
    },
    (run) => {
      if (!run) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    },
  );
  // Follow streamed text and deferred Markdown layout, but never pull a reader back down.
  createEffect(last, () => {
    follow = true;
    viewport.scrollTop = viewport.scrollHeight;
  });
  onSettled(() => {
    const observer = new ResizeObserver(() => {
      if (follow) viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(list);
    return () => observer.disconnect();
  });
  return (
    <div
      ref={viewport}
      class="min-h-0 flex-1 overflow-y-auto"
      onScroll={() => {
        follow = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 80;
      }}
    >
      <div
        ref={list}
        data-messages
        aria-live="polite"
        class="flex min-h-full flex-col gap-[18px] px-4 pt-4 pb-2 wrap-anywhere"
      >
        <Show when={props.chat.state.hasEarlier}>
          <button
            type="button"
            class="btn-secondary self-center text-xs"
            onClick={() => props.chat.loadEarlier()}
          >
            {msg("load_earlier")}
          </button>
        </Show>
        <For each={messages()} keyed={(message) => message.id} fallback={props.children}>
          {(message, index) => {
            const summary = () => {
              const previous = messages()[index() - 1]?.metadata;
              return !!previous && "kind" in previous && previous.kind === "summary";
            };
            const answer = () => {
              const meta = message().metadata;
              return "turn" in meta ? meta : null;
            };
            const recordingId = () => {
              const meta = answer();
              if (meta) {
                if (meta.turn.status === "running" || meta.turn.status === "waiting") return;
                return meta.recordingId;
              }
              return message().parts.find((part) => part.type === "data-recording")?.data.id;
            };
            return (
              <article
                data-role={message().role}
                class="shrink-0 [content-visibility:auto] [contain-intrinsic-size:auto_6rem]"
              >
                <Show
                  when={answer()}
                  fallback={
                    <UserMessage
                      chat={props.chat}
                      message={message()}
                      onCite={props.onCite}
                      onView={props.onView}
                      onDocument={props.onDocument}
                    />
                  }
                >
                  {(meta) => (
                    <Answer
                      now={now()}
                      chat={props.chat}
                      onCite={props.onCite}
                      onNew={props.onNew}
                      onView={props.onView}
                      onDocument={props.onDocument}
                      onChangeModel={props.onChangeModel}
                      message={message()}
                      summary={summary()}
                      turn={meta().turn}
                      model={meta().model}
                      task={meta().markdownTask}
                      last={message().id === last()}
                    />
                  )}
                </Show>
                <Show when={recordingId()} keyed>
                  {(id) => (
                    <div class={message().role === "user" ? "text-end" : "text-start"}>
                      <RecordingLink chat={props.chat} id={id} onRecording={props.onRecording} />
                    </div>
                  )}
                </Show>
              </article>
            );
          }}
        </For>
      </div>
    </div>
  );
};
