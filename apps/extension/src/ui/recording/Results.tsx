import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import type { Chat } from "../../chat/chat";
import { changes, type Endpoint, summarize } from "../../recording/report";
import { evidence } from "../../recording/share";
import type { Field, Row } from "../../recording/timeline";
import { msg } from "../i18n";
import type { Result } from "./client";

const pageSize = 8;

function download({ origin, fields, reason, rows }: Result) {
  const json = JSON.stringify({ origin, fields, reason, rows }, null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "sidesloth-recording.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function status(row: Row) {
  return typeof row.status === "number" ? row.status : msg(`record_${row.status}`);
}

function fieldText(row: Row, field: Field) {
  const unknown = msg("record_unknown");
  if (field === "metrics") {
    const duration = row.metrics ? `${row.metrics.durationMs.toFixed(1)} ms` : unknown;
    const size = row.metrics?.declaredBytes;
    return `${duration} · ${msg("record_length")}: ${size === undefined ? unknown : `${size} B`}`;
  }
  const values = row[field];
  return values && Object.keys(values).length ? JSON.stringify(values, null, 2) : unknown;
}

const Pager: Component<{ start: number; count: number; move: (start: number) => void }> = (
  props,
) => (
  <Show when={props.count > pageSize}>
    <div class="flex flex-wrap items-center justify-between text-xs">
      <button
        type="button"
        class="btn-ghost"
        disabled={!props.start}
        onClick={() => props.move(props.start - pageSize)}
      >
        {msg("record_previous")}
      </button>
      <span>
        {props.start + 1}–{Math.min(props.start + pageSize, props.count)} / {props.count}
      </span>
      <button
        type="button"
        class="btn-ghost"
        disabled={props.start + pageSize >= props.count}
        onClick={() => props.move(props.start + pageSize)}
      >
        {msg("record_next")}
      </button>
    </div>
  </Show>
);

function operation(row: Row) {
  const step =
    row.step === undefined
      ? msg("history_recording_unlinked")
      : `${msg("history_recording_step")} ${row.step}`;
  return row.segment === undefined
    ? row.step === undefined
      ? msg("record_operation")
      : step
    : `${msg("history_recording_segment")} ${row.segment} · ${step}`;
}

type Props = { result: Result; chat?: Chat | undefined; onShared?: () => void };

// The manual panel can stay open while another window clears the archive.
const Results: Component<Props> = (props) => {
  const [missing, setMissing] = createSignal<
    "history_recording_deleted" | "history_recording_error"
  >();
  createEffect(
    () => ({
      id: props.result.savedId,
      store: props.chat?.recordingStore,
      version: props.chat?.state.recordingsVersion,
    }),
    ({ id, store }) => {
      if (!id || !store) return;
      let current = true;
      void store.recordingRow(id).then(
        (row) => {
          if (current) setMissing(row ? undefined : "history_recording_deleted");
        },
        () => {
          if (current) setMissing("history_recording_error");
        },
      );
      return () => {
        current = false;
      };
    },
  );
  return (
    <Show when={missing()} fallback={<RecordingResults {...props} />}>
      {(notice) => <p role="status">{msg(notice())}</p>}
    </Show>
  );
};

export const RecordingResults: Component<Props> = (props) => {
  const rows = () => props.result.rows;
  const target = createMemo(() =>
    props.result.savedId && !props.result.detached ? props.chat?.recordingRecipient() : null,
  );
  // The provider key is a private binding, never a label. A changed binding resets the selection.
  const binding = createMemo(() => target()?.recipient);
  const [selection, setSelection] = createSignal(() => ({
    id: props.result.savedId,
    recipient: binding(),
    indices: [] as number[],
  }));
  const [rejected, setRejected] = createSignal(false);
  const toggle = (at: number, checked: boolean) => {
    setRejected(false);
    setSelection((s) => ({
      ...s,
      indices: checked
        ? [...s.indices, at].sort((a, b) => a - b)
        : s.indices.filter((index) => index !== at),
    }));
  };
  const preview = createMemo(() => {
    if (!selection().indices.length) return "";
    try {
      return evidence(rows(), selection().indices);
    } catch {
      return null;
    }
  });
  const attach = () => {
    const { id, recipient, indices } = selection();
    if (!id || !recipient || !preview()) return;
    if (!props.chat?.shareRecording({ id, recipient, indices })) return setRejected(true);
    props.onShared?.();
  };
  const groups = createMemo(() => summarize(rows()));
  const showOrigins = createMemo(() => groups().some((group) => group.origin !== undefined));
  const endpoint = ({ origin, method, path }: Endpoint) => {
    const label = `${method} ${path}`;
    return showOrigins() ? `${origin ?? props.result.origin} · ${label}` : label;
  };
  const [groupStart, setGroupStart] = createSignal(0);
  const [index, setIndex] = createSignal(0);
  const start = () => index() - (index() % pageSize);
  const page = createMemo(() => rows().slice(start(), start() + pageSize));
  let detail!: HTMLElement;
  const select = (at: number) => {
    setIndex(at);
    onSettled(() => {
      detail.focus();
    });
  };
  return (
    <div
      class="grid min-w-0 grid-cols-1 gap-3 wrap-anywhere"
      data-record-result={props.result.reason}
    >
      <div>
        <strong>
          {msg("record_start_origin")}: {props.result.origin}
        </strong>
        <p role="status">
          {msg(`record_end_${props.result.reason}`)} · {rows().length}
        </p>
        <p class="text-xs text-muted">{msg("record_coverage")}</p>
        <Show when={props.result.savedId}>
          <p class="text-xs text-muted">{msg("history_recording_saved")}</p>
        </Show>
        <button
          type="button"
          data-record-export
          class="btn-secondary mt-2 py-1"
          onClick={() => download(props.result)}
        >
          {msg("record_export")}
        </button>
      </div>
      <Show when={rows().length} fallback={<p>{msg("record_empty")}</p>}>
        <section>
          <h3 class="font-semibold">{msg("record_endpoints")}</h3>
          <For each={groups().slice(groupStart(), groupStart() + pageSize)}>
            {(group) => (
              <button
                type="button"
                data-endpoint
                class="menu-item justify-between"
                onClick={() => select(group.first)}
              >
                <span>{endpoint(group)}</span>
                <span class="shrink-0 text-muted">× {group.count}</span>
              </button>
            )}
          </For>
          <Pager start={groupStart()} count={groups().length} move={setGroupStart} />
        </section>
        <section>
          <h3 class="font-semibold">{msg("record_timeline")}</h3>
          <Show when={target()}>
            <p class="py-1 text-xs text-muted">{msg("history_recording_select")}</p>
          </Show>
          <For each={page()}>
            {(row, i) => {
              const at = () => start() + i();
              const checked = () => selection().indices.includes(at());
              return (
                <div class="flex items-center">
                  <Show when={target()}>
                    <input
                      type="checkbox"
                      class="mx-1 size-4 shrink-0"
                      data-share-request={at()}
                      aria-label={`R${at() + 1} ${endpoint(row)}`}
                      checked={checked()}
                      disabled={!checked() && selection().indices.length >= 20}
                      onChange={(event) => toggle(at(), event.currentTarget.checked)}
                    />
                  </Show>
                  <button
                    type="button"
                    class="menu-item block aria-current:bg-raised"
                    data-request={at()}
                    aria-current={index() === at() ? "true" : "false"}
                    onClick={() => select(at())}
                  >
                    <span class="block text-xs text-muted">
                      #{at() + 1} · +{row.at.toFixed(1)} ms · {status(row)}
                      <Show when={row.segment !== undefined || row.step !== undefined}>
                        {" "}
                        · {operation(row)}
                      </Show>
                    </span>
                    {endpoint(row)}
                  </button>
                </div>
              );
            }}
          </For>
          <Pager start={start()} count={rows().length} move={setIndex} />
          <Show when={selection().indices.length}>
            <div class="mt-2 grid min-w-0 grid-cols-1 gap-2 rounded-lg bg-raised p-2 text-xs">
              <strong>
                {msg("history_recording_preview")}: {target()?.label}
              </strong>
              <Show
                when={preview()}
                fallback={
                  <p role="alert" class="text-error">
                    {msg("history_recording_limit")}
                  </p>
                }
              >
                <code class="whitespace-pre-wrap" data-share-preview>
                  {preview()}
                </code>
                <button type="button" class="btn-primary" data-share-recording onClick={attach}>
                  {msg("history_recording_attach")} ({selection().indices.length}/20)
                </button>
              </Show>
              <Show when={rejected()}>
                <p role="alert" class="text-error">
                  {msg("history_recording_rejected")}
                </p>
              </Show>
              <button
                type="button"
                class="btn-ghost"
                onClick={() => setSelection((s) => ({ ...s, indices: [] }))}
              >
                {msg("record_clear")}
              </button>
            </div>
          </Show>
        </section>
        <Show when={rows()[index()]}>
          {(row) => (
            <section
              data-request-detail
              ref={detail}
              tabindex="-1"
              class="grid gap-2 rounded-lg border border-divider p-2"
            >
              <div>
                <h3 class="font-semibold">
                  #{index() + 1} {endpoint(row())}
                </h3>
                <p>
                  {operation(row())} · +{row().at.toFixed(1)} ms · {status(row())}
                </p>
              </div>
              <div data-changes>
                <h4 class="font-semibold">{msg("record_changes")}</h4>
                <For
                  each={changes(rows(), index())}
                  fallback={<p class="text-muted">{msg("record_no_changes")}</p>}
                >
                  {(change) => (
                    <p>
                      {msg(`record_${change.source}`)} · {change.key}: {change.before} →{" "}
                      {change.after}
                    </p>
                  )}
                </For>
              </div>
              <For each={props.result.fields}>
                {(field) => (
                  <div>
                    <h4 class="font-semibold">{msg(`record_${field}`)}</h4>
                    <code class="block whitespace-pre-wrap">{fieldText(row(), field)}</code>
                  </div>
                )}
              </For>
            </section>
          )}
        </Show>
      </Show>
    </div>
  );
};
export default Results;
