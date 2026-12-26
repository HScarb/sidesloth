import { type Component, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { changes, summarize } from "../../recording/report";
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
  if (field === "schema") return unknown;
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

const Results: Component<{ result: Result }> = (props) => {
  const rows = () => props.result.rows;
  const groups = createMemo(() => summarize(rows()));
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
    <div class="grid gap-3" data-record-result={props.result.reason}>
      <div>
        <strong>{props.result.origin}</strong>
        <p role="status">
          {msg(`record_end_${props.result.reason}`)} · {rows().length}
        </p>
        <p class="text-xs text-muted">
          {msg("record_local")} {msg("record_lost")}
        </p>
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
                <span>
                  {group.method} {group.path}
                </span>
                <span class="shrink-0 text-muted">× {group.count}</span>
              </button>
            )}
          </For>
          <Pager start={groupStart()} count={groups().length} move={setGroupStart} />
        </section>
        <section>
          <h3 class="font-semibold">{msg("record_timeline")}</h3>
          <For each={page()}>
            {(row, i) => (
              <button
                type="button"
                class="menu-item block aria-current:bg-raised"
                data-request={start() + i()}
                aria-current={index() === start() + i() ? "true" : "false"}
                onClick={() => select(start() + i())}
              >
                <span class="block text-xs text-muted">
                  #{start() + i() + 1} · +{row.at.toFixed(1)} ms · {status(row)}
                </span>
                {row.method} {row.path}
              </button>
            )}
          </For>
          <Pager start={start()} count={rows().length} move={setIndex} />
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
                  #{index() + 1} {row().method} {row().path}
                </h3>
                <p>
                  {msg("record_operation")} · +{row().at.toFixed(1)} ms · {status(row())}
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
