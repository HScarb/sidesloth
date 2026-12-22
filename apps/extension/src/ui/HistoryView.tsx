import { type Component, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../chat/chat";
import type { ConversationRow } from "../platform/chat-store";
import { Icon } from "./Icon";
import { language, msg } from "./i18n";

function historyDates() {
  const date = new Date();
  const today = date.setHours(0, 0, 0, 0);
  // Local midnights can be 23 or 25 hours apart.
  const yesterday = date.setDate(date.getDate() - 1);
  const time = new Intl.DateTimeFormat(language(), { hour: "2-digit", minute: "2-digit" });
  const day = new Intl.DateTimeFormat(language(), { month: "short", day: "numeric" });
  return {
    group: (ms: number) =>
      ms >= today
        ? ("history_today" as const)
        : ms >= yesterday
          ? ("history_yesterday" as const)
          : ("history_earlier" as const),
    label: (ms: number) => (ms >= yesterday ? time : day).format(ms),
  };
}

const Status: Component<{ status: ConversationRow["status"] }> = (props) => (
  <Show when={props.status || null}>
    {(status) => (
      <span
        data-status={status()}
        class="inline-flex shrink-0 items-center gap-1 rounded-full border border-divider px-1.5 text-[0.71875rem] leading-[1.125rem] data-[status=waiting]:border-action-border data-[status=waiting]:text-link data-[status=running]:bg-surface"
      >
        <Show when={status() === "running"}>
          <span class="run-dot size-1.5" />
        </Show>
        <Show when={status() === "waiting"}>
          <Icon name="lock" size={11} />
        </Show>
        {msg(`history_${status()}`)}
      </span>
    )}
  </Show>
);

const HistoryView: Component<{
  chat: Chat;
  onClose: () => void;
  onSelect: (id?: string) => void;
}> = (props) => {
  let back!: HTMLButtonElement;
  const dates = historyDates();
  const [confirm, setConfirm] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  let list!: HTMLDivElement;
  const size = 50;
  const [requested, setRequested] = createSignal(0);
  const length = () => props.chat.state.history.length;
  const offset = () => Math.min(requested(), Math.max(0, Math.floor((length() - 1) / size) * size));
  const rows = createMemo(() => props.chat.state.history.slice(offset(), offset() + size));
  const move = (delta: number) => {
    setConfirm(null);
    setRequested(offset() + delta);
    onSettled(() => {
      list.scrollTop = 0;
      back.focus();
    });
  };
  const remove = (id: string) => {
    setConfirm(null);
    void props.chat.deleteConversation(id);
  };
  onSettled(() => {
    back.focus();
    let closed = false;
    void Promise.resolve(props.chat.openHistory()).then(() => {
      if (!closed) setLoading(false);
    });
    return () => {
      closed = true;
      props.chat.closeHistory();
    };
  });
  return (
    <section
      role="dialog"
      aria-label={msg("history_title")}
      aria-modal="true"
      class="history-sheet absolute inset-0 z-10 flex flex-col bg-surface"
    >
      <div class="flex items-center gap-1 border-b border-divider p-2 pr-3">
        <button
          ref={back}
          type="button"
          class="icon-btn"
          aria-label={msg("history_back")}
          onClick={() => props.onClose()}
        >
          <Icon name="back" size={18} />
        </button>
        <h2 class="mr-auto text-[0.9375rem] font-semibold">{msg("history_title")}</h2>
        <button
          type="button"
          data-new-chat
          class="btn-secondary inline-flex items-center gap-1.5 px-2 py-1 text-xs"
          onClick={() => props.onSelect()}
        >
          <Icon name="new" size={14} />
          {msg("new_chat")}
        </button>
      </div>
      <div ref={list} class="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-4">
        <Show when={props.chat.state.error === "history-error"}>
          <p role="alert" class="p-2 text-sm text-error">
            {msg("error_history")}
          </p>
        </Show>
        <Show when={!loading() && !rows().length && props.chat.state.error !== "history-error"}>
          <p class="m-10 text-center text-[0.8125rem] text-muted">{msg("history_empty")}</p>
        </Show>
        <For each={rows()} keyed={(row) => row.id}>
          {(row, index) => (
            <>
              <Show
                when={
                  index() === 0 ||
                  dates.group(rows()[index() - 1]?.updatedAt ?? 0) !== dates.group(row().updatedAt)
                }
              >
                <h3 class="mx-2 mt-3 mb-1 text-xs text-muted">
                  {msg(dates.group(row().updatedAt))}
                </h3>
              </Show>
              <div
                data-conversation={row().id}
                aria-current={row().id === props.chat.state.conversationId ? "true" : "false"}
                class="group flex items-start gap-1 rounded-lg [contain-intrinsic-size:auto_56px] [content-visibility:auto] hover:bg-hover focus-within:bg-hover aria-[current=true]:bg-hover aria-[current=true]:inset-shadow-[3px_0_var(--color-action-border)]"
              >
                <div class="min-w-0 flex-1">
                  <button
                    type="button"
                    data-open-chat
                    class="grid w-full grid-cols-1 gap-px rounded-lg py-[7px] pr-1 pl-2.5 text-start -outline-offset-2"
                    onClick={() => props.onSelect(row().id)}
                  >
                    <span class="truncate" title={row().title}>
                      {row().title || msg("new_chat")}
                    </span>
                    <span class="flex items-center gap-2 text-xs text-muted">
                      <Show when={row().host}>
                        <span class="truncate">{row().host}</span>
                      </Show>
                      <span class="shrink-0">{dates.label(row().updatedAt)}</span>
                      <Status status={row().status} />
                    </span>
                  </button>
                  <Show when={confirm() === row().id}>
                    <div class="grid gap-2 p-2.5 text-[0.8125rem]">
                      <p>
                        {msg(
                          row().status === "running" || row().status === "waiting"
                            ? "history_delete_active"
                            : "history_delete",
                        )}
                      </p>
                      <div class="flex gap-2">
                        <button
                          type="button"
                          data-confirm-delete
                          class="rounded-lg bg-error px-2.5 py-1 text-surface"
                          onClick={() => remove(row().id)}
                        >
                          {msg("delete_chat")}
                        </button>
                        <button type="button" class="btn-ghost" onClick={() => setConfirm(null)}>
                          {msg("cancel")}
                        </button>
                      </div>
                    </div>
                  </Show>
                </div>
                <Show when={confirm() !== row().id}>
                  <button
                    type="button"
                    data-delete-chat
                    class="icon-btn mt-1.5 mr-1.5 size-[26px] text-muted opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
                    title={msg("delete_chat")}
                    aria-label={msg("history_delete_title", row().title)}
                    onClick={() => setConfirm(row().id)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </Show>
              </div>
            </>
          )}
        </For>
      </div>
      <Show when={length() > size}>
        <nav class="flex justify-between border-t border-divider p-2 text-[0.8125rem]">
          <button
            type="button"
            class="btn-ghost"
            data-history-newer
            disabled={!offset()}
            onClick={() => move(-size)}
          >
            {msg("history_newer")}
          </button>
          <button
            type="button"
            class="btn-ghost"
            data-history-older
            disabled={offset() + size >= length()}
            onClick={() => move(size)}
          >
            {msg("history_more")}
          </button>
        </nav>
      </Show>
    </section>
  );
};

export default HistoryView;
