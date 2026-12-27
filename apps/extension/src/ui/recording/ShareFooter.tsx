import { type Component, createSignal, onSettled, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import type { RecordingDraft } from "../../chat/types";
import { evidence, evidenceBatches, maxEvidenceRows } from "../../recording/share";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import type { Result } from "./client";

type Review = ReturnType<typeof evidenceBatches> & { replace?: boolean };

function replacesDraft(draft: RecordingDraft, id: string, indices: number[]) {
  if (!("id" in draft) || draft.id !== id) return true;
  const previous = draft.indices;
  if (!previous?.length) return false;
  return previous.length !== indices.length || previous.some((index, i) => index !== indices[i]);
}

const Preview: Component<{
  result: Result;
  label: string;
  review: Review;
  onClose: () => void;
  onAdd: (indices: number[]) => void;
}> = (props) => {
  const [page, setPage] = createSignal(0);
  const total = () => props.review.batches.length;
  const split = () => total() > 1 || props.review.oversized.length > 0;
  let dialog!: HTMLDialogElement;
  onSettled(() => {
    dialog.showModal();
    return () => dialog.close();
  });
  return (
    <dialog
      ref={dialog}
      aria-label={msg("record_preview_text")}
      class="m-auto max-h-[90dvh] w-[min(36rem,94vw)] flex-col gap-3 rounded-xl border border-divider bg-surface p-3 text-xs text-ink wrap-anywhere shadow-xl backdrop:bg-black/25 open:flex"
      onCancel={() => props.onClose()}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
    >
      <div class="flex items-center justify-between gap-2">
        <strong>
          {msg("history_recording_preview")}: {props.label}
        </strong>
        <button
          type="button"
          class="btn-ghost shrink-0"
          data-preview-close
          onClick={() => props.onClose()}
        >
          {msg(props.review.replace ? "cancel" : "options_close")}
        </button>
      </div>
      <Show when={props.review.oversized.length}>
        <p role="alert" class="max-h-20 shrink-0 overflow-auto text-warn">
          {msg("record_row_oversize", props.review.oversized.map((i) => `R${i + 1}`).join(", "))}
        </p>
      </Show>
      <Show when={split() && total()}>
        <p class="text-muted">{msg("record_batch_hint")}</p>
      </Show>
      <Show when={total() > 1}>
        <div class="flex items-center justify-between gap-1">
          <button
            type="button"
            class="btn-ghost"
            data-batch-prev
            disabled={!page()}
            onClick={() => setPage(page() - 1)}
          >
            {msg("record_previous")}
          </button>
          <span aria-live="polite">
            {page() + 1} / {total()}
          </span>
          <button
            type="button"
            class="btn-ghost"
            data-batch-next
            disabled={page() + 1 >= total()}
            onClick={() => setPage(page() + 1)}
          >
            {msg("record_next")}
          </button>
        </div>
      </Show>
      <Show when={props.review.batches[page()]} keyed>
        {(indices) => (
          <>
            <code
              class="min-h-20 overflow-auto rounded-lg bg-raised p-2 whitespace-pre-wrap"
              data-share-preview
            >
              {evidence(props.result.rows, indices, props.result.origin)}
            </code>
            <Show when={props.review.replace}>
              <p role="alert">{msg("record_replace_confirm")}</p>
            </Show>
            <button
              type="button"
              class="btn-primary self-end"
              data-confirm-replace={props.review.replace || undefined}
              data-share-batch={split() || undefined}
              onClick={() => props.onAdd(indices)}
            >
              {msg(
                props.review.replace
                  ? "record_replace"
                  : split()
                    ? "record_cite_batch"
                    : "record_cite",
              )}{" "}
              ({indices.length})
            </button>
          </>
        )}
      </Show>
    </dialog>
  );
};

export const ShareFooter: Component<{
  result: Result;
  chat: Chat;
  recipient: string;
  label: string;
  selected: readonly number[];
  matches: readonly number[];
  current: number | undefined;
  onSelect: (indices: number[]) => void;
  onShared: () => void;
}> = (props) => {
  // Any change in the source, destination or selection invalidates an open review.
  const [state, setState] = createSignal(() => ({
    id: props.result.savedId,
    recipient: props.recipient,
    draft: props.chat.state.recording,
    indices: props.selected.length
      ? props.selected
      : props.current === undefined
        ? props.matches
        : [props.current],
    review: null as Review | null,
    rejected: false,
  }));
  const open = (review: Review | null) => setState((s) => ({ ...s, review, rejected: false }));
  const add = (indices: number[]) => {
    const { id, recipient, draft, review } = state();
    if (!id) return;
    if (draft && !review?.replace && replacesDraft(draft, id, indices)) {
      open({ batches: [indices], oversized: [], replace: true });
      return;
    }
    const preview = evidence(props.result.rows, indices, props.result.origin);
    if (!props.chat.shareRecording({ id, recipient, indices }, preview)) {
      setState((s) => ({ ...s, review: null, rejected: true }));
      return;
    }
    open(null);
    props.onShared();
  };
  // Compute the byte-heavy part only on explicit review or attachment, never on a checkbox change.
  const review = (preview: boolean) => {
    const plan = evidenceBatches(props.result.rows, state().indices, props.result.origin);
    const first = plan.batches[0];
    const explicit = props.selected.length > 0 || props.current !== undefined;
    if (explicit && !preview && first && plan.batches.length === 1 && !plan.oversized.length) {
      add(first);
    } else open(plan);
  };
  const selectAll = () => {
    const indices = new Set([...props.selected, ...props.matches]);
    props.onSelect([...indices].sort((a, b) => a - b));
  };
  const action = () => {
    if (props.selected.length > maxEvidenceRows) return msg("record_cite_batches");
    if (!props.selected.length && props.current !== undefined) return msg("record_cite_current");
    return msg("record_cite");
  };
  return (
    <footer class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-divider px-3 py-3 text-xs">
      <div class="flex flex-wrap items-center gap-x-1">
        <strong>{msg("record_selected_count", String(props.selected.length))}</strong>
        <Show when={props.selected.length}>
          <button
            type="button"
            class="btn-ghost px-1"
            data-record-clear
            onClick={() => props.onSelect([])}
          >
            {msg("record_clear")}
          </button>
        </Show>
        <button
          type="button"
          class="btn-ghost px-1 text-[var(--rec-blue)]"
          hidden={
            !!props.selected.length &&
            props.matches.every((index) => props.selected.includes(index))
          }
          data-select-all
          disabled={!props.matches.length}
          onClick={selectAll}
        >
          {msg("record_select_all", String(props.matches.length))}
        </button>
      </div>
      <div class="flex min-w-0 grow basis-56 items-center justify-end gap-1">
        <button
          type="button"
          class="btn-ghost flex min-w-0 items-center gap-2 px-1"
          data-record-preview
          aria-label={`${msg("history_recording_preview")}: ${props.label}`}
          title={`${msg("history_recording_preview")}: ${props.label}`}
          disabled={!state().indices.length}
          onClick={() => review(true)}
        >
          <span class="truncate text-muted">{props.label}</span>
          <span class="shrink-0">{msg("record_preview_text")}</span>
        </button>
        <button
          type="button"
          class="btn-primary inline-flex shrink-0 items-center gap-1.5 text-[0.8125rem]"
          data-share-recording
          disabled={!state().indices.length}
          onClick={() => review(false)}
        >
          <Icon name="qa" size={16} />
          {action()}
        </button>
      </div>
      <Show when={state().rejected}>
        <p role="alert" class="text-error">
          {msg("history_recording_rejected")}
        </p>
      </Show>
      <Show when={state().review} keyed>
        {(plan) => (
          <Preview
            result={props.result}
            label={props.label}
            review={plan}
            onClose={() => open(null)}
            onAdd={add}
          />
        )}
      </Show>
    </footer>
  );
};
