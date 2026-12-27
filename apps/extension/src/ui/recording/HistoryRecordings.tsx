import { type Component, createEffect, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import type { ConversationRow } from "../../platform/chat-store";
import type { RecordingRow } from "../../recording/archive";
import { language, msg } from "../i18n";
import { HistoryDetail } from "./HistoryDetail";

const size = 50;

async function page(chat: Chat, offset: number, conversation?: string) {
  const store = chat.recordingStore;
  if (!conversation) return store.recordings(size + 1, offset);
  const ids = await store.conversationRecordings(conversation);
  const entries = await Promise.all(
    ids.slice(offset, offset + size + 1).map((id) => store.recordingRow(id)),
  );
  return entries.filter((entry) => entry !== undefined);
}

export const HistoryRecordings: Component<{
  chat: Chat;
  initial: string | undefined;
  conversation: ConversationRow | undefined;
  onSelect: (id: string) => void;
  onShared: () => void;
  onAll: () => void;
}> = (props) => {
  const date = new Intl.DateTimeFormat(language(), { dateStyle: "medium", timeStyle: "short" });
  const [active, setActive] = createSignal(() => props.initial);
  const [offset, setOffset] = createSignal(0);
  const [entries, setEntries] = createSignal<RecordingRow[]>();
  const [failed, setFailed] = createSignal(false);
  let list!: HTMLDivElement;
  let returnTo: HTMLButtonElement | undefined;

  createEffect(
    () => ({ id: active(), start: offset(), version: props.chat.state.recordingsVersion }),
    ({ id, start }) => {
      if (id) return;
      let current = true;
      void page(props.chat, start, props.conversation?.id).then(
        (rows) => {
          if (!current) return;
          setFailed(false);
          if (!rows.length && start) return setOffset(start - size);
          setEntries(rows);
        },
        () => {
          if (current) setFailed(true);
        },
      );
      return () => {
        current = false;
      };
    },
  );
  const move = (start: number) => {
    setEntries(undefined);
    setOffset(start);
    onSettled(() => {
      list.scrollTop = 0;
      list.focus();
    });
  };
  const back = () => {
    setActive(undefined);
    onSettled(() => {
      if (returnTo?.isConnected) returnTo.focus();
      else list.focus();
    });
  };
  return (
    <div class="flex min-h-0 flex-1 flex-col text-[0.8125rem] wrap-anywhere">
      <Show when={active()} keyed>
        {(id) => (
          <HistoryDetail
            id={id}
            chat={props.chat}
            onBack={back}
            onSelect={props.onSelect}
            onShared={props.onShared}
          />
        )}
      </Show>
      <div
        ref={list}
        role="tabpanel"
        aria-label={msg("history_recordings")}
        hidden={!!active()}
        tabindex="-1"
        class="min-h-0 flex-1 overflow-y-auto p-2 -outline-offset-2"
      >
        <Show when={props.conversation}>
          {(conversation) => (
            <div class="mb-1 border-b border-divider p-1">
              <p>
                {msg("history_related_recordings")}: {conversation().title || msg("new_chat")}
              </p>
              <button type="button" class="btn-ghost" onClick={() => props.onAll()}>
                {msg("history_all_recordings")}
              </button>
            </div>
          )}
        </Show>
        <Show when={failed()}>
          <p role="alert" class="p-2 text-error">
            {msg("history_recording_error")}
          </p>
        </Show>
        <Show when={!failed() && entries()?.length === 0}>
          <p class="m-10 text-center text-muted">{msg("history_no_recordings")}</p>
        </Show>
        <For each={entries()?.slice(0, size)} keyed={(entry) => entry.id}>
          {(entry) => (
            <button
              class="grid w-full grid-cols-1 gap-1 rounded-lg p-2 text-start [contain-intrinsic-size:auto_64px] [content-visibility:auto] hover:bg-hover focus-visible:bg-hover"
              type="button"
              data-open-recording={entry().id}
              onClick={(event) => {
                returnTo = event.currentTarget;
                setActive(entry().id);
              }}
            >
              <strong>
                {msg("record_start_origin")}: {entry().origin}
              </strong>
              <span class="text-xs text-muted">
                {date.format(entry().createdAt)} · {msg("record_timeline")} ({entry().count})
              </span>
            </button>
          )}
        </For>
      </div>
      <Show when={!active() && (offset() || (entries()?.length ?? 0) > size)}>
        <nav class="flex flex-wrap justify-between border-t border-divider p-2">
          <button
            type="button"
            class="btn-ghost"
            disabled={!offset()}
            onClick={() => move(offset() - size)}
          >
            {msg("record_previous")}
          </button>
          <button
            type="button"
            class="btn-ghost"
            data-recordings-older
            disabled={(entries()?.length ?? 0) <= size}
            onClick={() => move(offset() + size)}
          >
            {msg("record_next")}
          </button>
        </nav>
      </Show>
    </div>
  );
};
