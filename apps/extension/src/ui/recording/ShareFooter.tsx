import { type Component, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import type { RecordingDraft } from "../../chat/types";
import {
  evidence,
  evidenceBatches,
  maxEvidenceRows,
  networkBatches,
  networkEvidence,
  networkFields,
  networkValue,
} from "../../recording/share";
import type { Field } from "../../recording/timeline";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import type { Result } from "./client";
import type { NetworkSource } from "./Results";

type Source = Result | NetworkSource;
type Review = ReturnType<typeof evidenceBatches> & { replace?: boolean; hidden?: number };

function text(source: Source, indices: number[], fields: Field[]) {
  return "network" in source
    ? networkEvidence(source.rows, indices, fields)
    : evidence(source.rows, indices, source.origin);
}

function replacesDraft(draft: RecordingDraft, id: string, indices: number[]) {
  if (!("id" in draft) || draft.id !== id) return true;
  const previous = draft.indices;
  if (!previous?.length) return false;
  return previous.length !== indices.length || previous.some((index, i) => index !== indices[i]);
}

const Preview: Component<{
  result: Source;
  label: string;
  review: Review;
  indices: readonly number[];
  busy: boolean;
  onClose: () => void;
  onAdd: (indices: number[], fields: Field[], preview: string) => void;
}> = (props) => {
  const [page, setPage] = createSignal(0);
  const [fields, setFields] = createSignal<Field[]>([]);
  const plan = createMemo(() =>
    "network" in props.result && fields().length
      ? networkBatches(props.result.rows, props.indices, fields())
      : props.review,
  );
  const total = () => plan().batches.length;
  const split = () => total() > 1 || plan().oversized.length > 0;
  const choose = (field: Field, checked: boolean) => {
    setFields((previous) =>
      networkFields.filter((key) => (key === field ? checked : previous.includes(key))),
    );
    setPage(0);
  };
  const preview = createMemo(() => {
    const indices = plan().batches[page()];
    return indices && { indices, fields: fields(), value: text(props.result, indices, fields()) };
  });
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
      onCancel={(event) => {
        if (props.busy) event.preventDefault();
        else props.onClose();
      }}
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
          disabled={props.busy}
          onClick={() => props.onClose()}
        >
          {msg(props.review.replace ? "cancel" : "options_close")}
        </button>
      </div>
      <Show when={"network" in props.result}>
        <fieldset class="flex flex-wrap gap-x-3 gap-y-1" disabled={props.busy}>
          <legend class="mb-1 text-muted">{msg("network_inspector_fields")}</legend>
          <For each={networkFields}>
            {(field) => {
              const available = createMemo(() => {
                const source = props.result;
                return (
                  "network" in source &&
                  props.indices.some((i) => networkValue(source.rows[i], field) !== undefined)
                );
              });
              return (
                <label
                  class="inline-flex items-center gap-1 has-disabled:text-muted"
                  title={available() ? undefined : msg("network_inspector_unavailable")}
                >
                  <input
                    type="checkbox"
                    data-network-field={field}
                    disabled={!available()}
                    checked={fields().includes(field)}
                    onChange={(event) => choose(field, event.currentTarget.checked)}
                  />
                  {msg(field === "metrics" ? "record_duration" : `record_${field}`)}
                </label>
              );
            }}
          </For>
        </fieldset>
        <Show when={props.review.hidden}>
          <p role="alert" class="text-warn">
            {msg("network_inspector_hidden", String(props.review.hidden))}
          </p>
        </Show>
      </Show>
      <Show when={plan().oversized.length}>
        <p role="alert" class="max-h-20 shrink-0 overflow-auto text-warn">
          {msg(
            "record_row_oversize",
            plan()
              .oversized.map((i) => `R${i + 1}`)
              .join(", "),
          )}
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
            disabled={props.busy || !page()}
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
            disabled={props.busy || page() + 1 >= total()}
            onClick={() => setPage(page() + 1)}
          >
            {msg("record_next")}
          </button>
        </div>
      </Show>
      <Show when={preview()} keyed>
        {(batch) => (
          <>
            <code
              class="min-h-20 overflow-auto rounded-lg bg-raised p-2 whitespace-pre-wrap"
              data-share-preview
            >
              {batch.value}
            </code>
            <Show when={props.review.replace}>
              <p role="alert">
                {msg(
                  "network" in props.result
                    ? "network_inspector_replace_confirm"
                    : "record_replace_confirm",
                )}
              </p>
            </Show>
            <button
              type="button"
              class="btn-primary self-end"
              data-preview-add
              disabled={props.busy}
              data-confirm-replace={props.review.replace || undefined}
              data-share-batch={split() || undefined}
              onClick={() => props.onAdd(batch.indices, batch.fields, batch.value)}
            >
              {msg(
                props.review.replace
                  ? "network" in props.result
                    ? "network_inspector_replace"
                    : "record_replace"
                  : split()
                    ? "record_cite_batch"
                    : "record_cite",
              )}{" "}
              ({batch.indices.length})
            </button>
          </>
        )}
      </Show>
    </dialog>
  );
};

export const ShareFooter: Component<{
  result: Source;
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
    id: "network" in props.result ? undefined : props.result.savedId,
    recipient: props.recipient,
    draft: props.chat.state.recording,
    indices: props.selected.length
      ? props.selected
      : props.current === undefined
        ? props.matches
        : [props.current],
    review: null as Review | null,
    rejected: false,
    pending: false,
  }));
  const busy = () =>
    state().pending || ("network" in props.result && props.result.network.refreshing);
  const open = (review: Review | null) => setState((s) => ({ ...s, review, rejected: false }));
  const add = async (indices: number[], fields: Field[], preview: string) => {
    if (busy()) return;
    const { id, recipient, draft, review } = state();
    if ("network" in props.result) {
      const request = { ...state(), pending: true, rejected: false };
      setState(request);
      const ok = await props.result.network
        .onAdd(indices, fields, recipient, preview)
        .catch(() => false);
      // A destination or selection change has its own state and cannot receive a late rejection.
      setState((s) => (s === request ? { ...s, pending: false, rejected: !ok, review: null } : s));
      return;
    }
    if (!id) return;
    if (draft && !review?.replace && replacesDraft(draft, id, indices)) {
      open({ batches: [indices], oversized: [], replace: true });
      return;
    }
    if (!props.chat.shareRecording({ id, recipient, indices }, preview)) {
      setState((s) => ({ ...s, review: null, rejected: true }));
      return;
    }
    open(null);
    props.onShared();
  };
  // Compute the byte-heavy part only on explicit review or attachment, never on a checkbox change.
  const review = (preview: boolean) => {
    const { indices, draft } = state();
    const source = props.result;
    const plan: Review =
      "network" in source
        ? networkBatches(source.rows, indices, [])
        : evidenceBatches(source.rows, indices, source.origin);
    if ("network" in source) {
      const visible = new Set(props.matches);
      plan.hidden = props.selected.filter((i) => !visible.has(i)).length;
      plan.replace = !!draft;
    }
    const first = plan.batches[0];
    const explicit = props.selected.length > 0 || props.current !== undefined;
    if (
      explicit &&
      !preview &&
      !plan.replace &&
      !plan.hidden &&
      first &&
      plan.batches.length === 1 &&
      !plan.oversized.length
    ) {
      void add(first, [], text(source, first, []));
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
          disabled={busy() || !state().indices.length}
          onClick={() => review(true)}
        >
          <span class="truncate text-muted">{props.label}</span>
          <span class="shrink-0">{msg("record_preview_text")}</span>
        </button>
        <button
          type="button"
          class="btn-primary inline-flex shrink-0 items-center gap-1.5 text-[0.8125rem]"
          data-share-recording
          disabled={busy() || !state().indices.length}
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
            indices={state().indices}
            busy={busy()}
            onClose={() => open(null)}
            onAdd={add}
          />
        )}
      </Show>
    </footer>
  );
};
