import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  Loading,
  lazy,
  onSettled,
  Show,
} from "solid-js";
import type { Chat } from "../../chat/chat";
import { replySchema, sendMessage } from "../../platform/protocol";
import type { Recording } from "../../recording/archive";
import { Icon } from "../Icon";
import { msg } from "../i18n";

const Results = lazy(async () => ({ default: (await import("./Results")).RecordingResults }));

export const HistoryDetail: Component<{
  id: string;
  chat: Chat;
  onBack: () => void;
  onSelect: (id: string) => void;
  onShared: () => void;
}> = (props) => {
  const [recording, setRecording] = createSignal<Recording | null>();
  const [references, setReferences] = createSignal<string[]>([]);
  const [start, setStart] = createSignal(0);
  const [failed, setFailed] = createSignal(false);
  const [confirm, setConfirm] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [deleteFailed, setDeleteFailed] = createSignal(false);
  let back!: HTMLButtonElement;
  let remove!: HTMLButtonElement;
  let cancel!: HTMLButtonElement;
  let closed = false;
  onSettled(() => {
    back.focus();
    return () => {
      closed = true;
    };
  });

  // Timelines are immutable. Recheck just the header and links on archive changes.
  let loaded = false;
  createEffect(
    () => ({
      id: props.id,
      store: props.chat.recordingStore,
      version: props.chat.state.recordingsVersion,
    }),
    ({ id, store }) => {
      let current = true;
      const load = async () => {
        const data = loaded ? await store.recordingRow(id) : await store.recording(id);
        if (!current) return;
        loaded = true;
        if (!data) setRecording(null);
        else if ("rows" in data) setRecording(data);
        setFailed(false);
        if (!data) return;
        const links = await store.recordingConversations(id);
        if (current) setReferences(links);
      };
      void load().catch(() => {
        if (current) setFailed(true);
      });
      return () => {
        current = false;
      };
    },
  );
  const links = createMemo(() => {
    const ids = new Set(references());
    const history = props.chat.state.history;
    return {
      source: history.find((chat) => chat.id === recording()?.conversationId),
      others: history.filter((chat) => ids.has(chat.id)),
    };
  });
  const size = 8;
  const offset = () =>
    Math.min(start(), Math.max(0, Math.floor((links().others.length - 1) / size) * size));
  const ask = (show: boolean) => {
    setConfirm(show);
    setDeleteFailed(false);
    onSettled(() => (show ? cancel : remove).focus());
  };
  const erase = async () => {
    setBusy(true);
    try {
      const reply = replySchema.parse(
        await sendMessage("chat", { type: "delete-recording", id: props.id }),
      );
      if (closed) return;
      if (reply.ok) return props.onBack();
    } catch {
      // A missing acknowledgement is not proof the recording was deleted.
    }
    if (closed) return;
    setBusy(false);
    setDeleteFailed(true);
  };
  return (
    <div
      role="tabpanel"
      aria-label={msg("record_results")}
      class="flex min-h-0 flex-1 flex-col overflow-y-auto pt-2 [&>:not(.rec-results)]:shrink-0 [&>:not(.rec-results)]:px-2"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.stopPropagation();
        if (confirm() && !busy()) ask(false);
        else props.onBack();
      }}
    >
      <div class="mb-2 flex flex-wrap items-center justify-between gap-1">
        <button
          ref={back}
          type="button"
          class="btn-ghost inline-flex items-center"
          onClick={() => props.onBack()}
        >
          <Icon name="back" />
          {msg("history_back_recordings")}
        </button>
        <Show when={recording() && !confirm()}>
          <button
            ref={remove}
            type="button"
            class="btn-ghost text-error"
            data-delete-recording
            onClick={() => ask(true)}
          >
            {msg("history_recording_delete")}
          </button>
        </Show>
      </div>
      <Show when={failed()}>
        <p role="alert" class="text-error">
          {msg("history_recording_error")}
        </p>
      </Show>
      <Show when={recording() === null}>
        <p role="status">{msg("history_recording_deleted")}</p>
      </Show>
      <Show when={recording()}>
        {(data) => (
          <>
            <Show when={confirm()}>
              <div
                role="alertdialog"
                aria-label={msg("history_recording_delete")}
                class="mb-2 rounded-lg border border-divider p-2"
              >
                <p>{msg("history_recording_confirm")}</p>
                <Show when={deleteFailed()}>
                  <p role="alert" class="text-error">
                    {msg("history_recording_delete_failed")}
                  </p>
                </Show>
                <div class="mt-2 flex flex-wrap gap-1">
                  <button
                    ref={cancel}
                    type="button"
                    class="btn-ghost"
                    disabled={busy()}
                    data-cancel-recording-delete
                    onClick={() => ask(false)}
                  >
                    {msg("cancel")}
                  </button>
                  <button
                    type="button"
                    class="rounded-lg bg-error px-2 py-1 text-surface"
                    disabled={busy()}
                    data-confirm-recording-delete
                    onClick={() => void erase()}
                  >
                    {msg("history_recording_delete")}
                  </button>
                </div>
              </div>
            </Show>
            <Show when={links().source}>
              {(source) => (
                <button
                  type="button"
                  class="btn-ghost block w-full truncate text-start"
                  data-recording-source
                  onClick={() => props.onSelect(source().id)}
                >
                  {msg("history_recording_source")}: {source().title || msg("new_chat")}
                </button>
              )}
            </Show>
            <Show when={links().others.length}>
              <details class="mb-2 p-1">
                <summary class="cursor-pointer">
                  {msg("history_recording_references")} ({links().others.length})
                </summary>
                <For each={links().others.slice(offset(), offset() + size)}>
                  {(chat) => (
                    <button
                      type="button"
                      class="btn-ghost block w-full truncate text-start [content-visibility:auto]"
                      data-recording-reference={chat.id}
                      onClick={() => props.onSelect(chat.id)}
                    >
                      {chat.title || msg("new_chat")}
                    </button>
                  )}
                </For>
                <Show when={links().others.length > size}>
                  <div class="flex flex-wrap justify-between">
                    <button
                      type="button"
                      class="btn-ghost"
                      disabled={!offset()}
                      onClick={() => setStart(offset() - size)}
                    >
                      {msg("record_previous")}
                    </button>
                    <button
                      type="button"
                      class="btn-ghost"
                      disabled={offset() + size >= links().others.length}
                      onClick={() => setStart(offset() + size)}
                    >
                      {msg("record_next")}
                    </button>
                  </div>
                </Show>
              </details>
            </Show>
            <Loading>
              <Results
                result={{ ...data(), type: "result", savedId: data().id }}
                chat={props.chat}
                onShared={props.onShared}
              />
            </Loading>
          </>
        )}
      </Show>
    </div>
  );
};
