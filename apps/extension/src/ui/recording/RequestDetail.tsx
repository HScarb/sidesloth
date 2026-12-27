import {
  type Component,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { changes } from "../../recording/report";
import { evidenceLine } from "../../recording/share";
import type { Field, Row } from "../../recording/timeline";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import type { Result } from "./client";
import "./detail.css";

type Props = {
  result: Result;
  index: number;
  expanded: boolean;
  onExpand: () => void;
  onClose: () => void;
  prev?: number | undefined;
  next?: number | undefined;
  onSelect: (index: number) => void;
  checked?: boolean | undefined;
  onCheck: (checked: boolean) => void;
};

const tabs = ["general", "payload", "headers", "raw"] as const;
type Tab = (typeof tabs)[number];
const chunkSize = 4096;
const pairCount = 8;

const Pager: Component<{
  start: number;
  count: number;
  size: number;
  move: (start: number) => void;
}> = (props) => (
  <Show when={props.count > props.size}>
    <div class="flex flex-wrap items-center justify-between gap-1 text-muted">
      <button
        type="button"
        class="btn-ghost"
        disabled={!props.start}
        onClick={() => props.move(props.start - props.size)}
      >
        {msg("record_previous")}
      </button>
      <span>
        {props.start / props.size + 1} / {Math.ceil(props.count / props.size)}
      </span>
      <button
        type="button"
        class="btn-ghost"
        disabled={props.start + props.size >= props.count}
        onClick={() => props.move(props.start + props.size)}
      >
        {msg("record_next")}
      </button>
    </div>
  </Show>
);

// Color the serialized text without parsing or rewriting values across page boundaries.
function jsonParts(text: string, start: number, end: number) {
  const parts = [];
  let offset = start;
  for (const match of text.matchAll(
    /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/g,
  )) {
    const from = match.index;
    if (from >= end) break;
    const to = from + match[0].length;
    if (to <= start) continue;
    if (from > offset) parts.push({ text: text.slice(offset, from), kind: "" });
    const kind = match[0][0] === '"' ? (text[to] === ":" ? "key" : "string") : "literal";
    parts.push({ text: text.slice(Math.max(start, from), Math.min(end, to)), kind });
    offset = to;
  }
  if (offset < end) parts.push({ text: text.slice(offset, end), kind: "" });
  return parts;
}

const PagedText: Component<{ text: string; json?: boolean }> = (props) => {
  const [start, move] = createSignal(0);
  // Serializing a large header must not run again on every page turn.
  const text = createMemo(() => props.text);
  const cut = (n: number) => {
    const code = text().charCodeAt(n);
    return n > 0 && code >= 0xdc00 && code <= 0xdfff ? n - 1 : n;
  };
  return (
    <>
      <code>
        <Show when={props.json} fallback={text().slice(cut(start()), cut(start() + chunkSize))}>
          <For each={jsonParts(text(), cut(start()), cut(start() + chunkSize))}>
            {(part) =>
              part.kind ? <span class={`rec-json-${part.kind}`}>{part.text}</span> : part.text
            }
          </For>
        </Show>
      </code>
      <Pager start={start()} count={text().length} size={chunkSize} move={move} />
    </>
  );
};

type DataField = Exclude<Field, "metrics">;
type Pair = [string, string | number | number[]];

function fieldData(row: Row, field: DataField, selected: boolean): string | Pair[] {
  if (row[field] === undefined) return msg(selected ? "record_unknown" : "record_not_recorded");
  if (row.format === undefined) return Object.entries(row[field] ?? {});
  const value = row[field];
  if (typeof value === "string") {
    if (!value) return msg("record_field_empty");
    // Keep the actual body intact, including whitespace, duplicate keys and large JSON numbers.
    return field === "query" ? [...new URLSearchParams(value)] : value;
  }
  if (Array.isArray(value)) return value;
  return msg(`record_${value.unavailable}`);
}

const FieldGroup: Component<{ row: Row; field: DataField; fields: Field[] }> = (props) => {
  const data = createMemo(() =>
    fieldData(props.row, props.field, props.fields.includes(props.field)),
  );
  const [start, move] = createSignal(0);
  const headers = () => props.field === "requestHeaders" || props.field === "responseHeaders";
  return (
    <details open data-field-value={props.field}>
      <summary>{msg(`record_${props.field}`)}</summary>
      <div class="rec-values">
        <Show when={data()} keyed>
          {(value) =>
            typeof value === "string" ? (
              <PagedText text={value} />
            ) : (
              <Show when={value.length} fallback={<code>{msg("record_field_empty")}</code>}>
                <dl class={headers() ? "rec-headers" : "rec-pairs"}>
                  <For each={headers() ? value : value.slice(start(), start() + pairCount)}>
                    {([name, item]) => {
                      const key = name || msg("record_field_empty");
                      const text =
                        typeof item === "string"
                          ? item || msg("record_field_empty")
                          : JSON.stringify(item);
                      return (
                        <div>
                          <dt title={headers() ? key : undefined}>
                            {headers() ? key : <PagedText text={key} />}
                          </dt>
                          <dd>{headers() ? text : <PagedText text={text} />}</dd>
                        </div>
                      );
                    }}
                  </For>
                </dl>
                <Show when={!headers()}>
                  <Pager start={start()} count={value.length} size={pairCount} move={move} />
                </Show>
              </Show>
            )
          }
        </Show>
      </div>
    </details>
  );
};

function rawText(row: Row, startOrigin: string) {
  const data = { ...row, origin: row.origin ?? startOrigin };
  // Indenting every byte of a large binary header can multiply its size many times over.
  const compact = JSON.stringify(data);
  return compact.length > chunkSize ? compact : JSON.stringify(data, null, 2);
}

export function operation(row: Row) {
  const step =
    row.step === undefined
      ? msg("history_recording_unlinked")
      : `${msg("history_recording_step")} ${row.step}`;
  if (row.segment !== undefined)
    return `${msg("history_recording_segment")} ${row.segment} · ${step}`;
  return row.step === undefined ? msg("record_operation") : step;
}

const General: Component<{ row: Row; url: string; result: Result; index: number }> = (props) => {
  const differences = createMemo(() =>
    changes(props.result.rows, props.index)
      .map(
        ({ source, key, before, after }) =>
          `${msg(`record_${source}`)} · ${key}: ${JSON.stringify(before)} → ${JSON.stringify(after)}`,
      )
      .join("\n"),
  );
  const missing = () =>
    msg(props.result.fields.includes("metrics") ? "record_unknown" : "record_not_recorded");
  return (
    <>
      <details open>
        <summary>{msg("record_general")}</summary>
        <div class="rec-values">
          <dl>
            <dt class="rec-url">{msg("record_url")}</dt>
            <dd class="rec-url" dir="ltr">
              <PagedText text={props.url} />
            </dd>
            <dt>{msg("record_method")}</dt>
            <dd>{props.row.method}</dd>
            <dt>{msg("record_status")}</dt>
            <dd>
              {typeof props.row.status === "number"
                ? props.row.status
                : msg(`record_${props.row.status}`)}
            </dd>
            <dt>{msg("record_start_time")}</dt>
            <dd>+{props.row.at.toFixed(1)} ms</dd>
          </dl>
          <dl data-field-value="metrics">
            <dt>{msg("record_duration")}</dt>
            <dd>
              {props.row.metrics ? `${props.row.metrics.durationMs.toFixed(1)} ms` : missing()}
            </dd>
            <dt>{msg("record_length")}</dt>
            <dd>
              {props.row.metrics?.declaredBytes === undefined
                ? missing()
                : `${props.row.metrics.declaredBytes} B`}
            </dd>
          </dl>
          <p class="text-muted">{operation(props.row)}</p>
        </div>
      </details>
      <details open data-changes>
        <summary>{msg("record_changes")}</summary>
        <div class="rec-values">
          <Show
            when={differences()}
            fallback={<p class="text-muted">{msg("record_no_changes")}</p>}
          >
            <PagedText text={differences()} />
          </Show>
        </div>
      </details>
    </>
  );
};

export const RequestDetail: Component<Props> = (props) => {
  const [tab, setTab] = createSignal<Tab>("general");
  const id = createUniqueId();
  const expandLabel = () => msg(props.expanded ? "record_detail_restore" : "record_detail_expand");
  const select = (index?: number) => {
    if (index !== undefined) props.onSelect(index);
  };
  let content!: HTMLDivElement;
  const switchTo = (next: Tab) => {
    setTab(next);
    content.scrollTop = 0;
  };
  return (
    <aside
      data-request-detail
      class="rec-detail"
      aria-label={msg("record_detail")}
      onKeyDown={(event) => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        if (event.key === "Escape") props.onClose();
        else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && event.target !== content)
          select(event.key === "ArrowUp" ? props.prev : props.next);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Show when={props.result.rows[props.index]} keyed>
        {(row) => {
          const url = () =>
            (row.origin ?? props.result.origin) +
            row.path +
            (typeof row.query === "string" ? row.query : "");
          const [notice, setNotice] = createSignal("");
          let close!: HTMLButtonElement;
          let timer: ReturnType<typeof setTimeout> | undefined;
          let copyId = 0;
          onSettled(() => {
            content.scrollTop = 0;
            close.focus({ preventScroll: true });
            return () => {
              copyId++;
              clearTimeout(timer);
            };
          });
          const copy = async () => {
            const current = ++copyId;
            clearTimeout(timer);
            let message: string;
            try {
              await navigator.clipboard.writeText(
                evidenceLine(row, props.index, props.result.origin),
              );
              message = msg("copied");
            } catch {
              message = msg("copy_failed");
            }
            if (current !== copyId) return;
            setNotice(message);
            timer = setTimeout(() => setNotice(""), 2600);
          };
          return (
            <>
              <div class="rec-detail-top">
                <button
                  type="button"
                  class="icon-btn"
                  ref={close}
                  data-detail-close
                  aria-label={msg("record_detail_close")}
                  title={`${msg("record_detail_close")} (Esc)`}
                  onClick={() => props.onClose()}
                >
                  <Icon name="close" />
                </button>
                <Show when={props.checked !== undefined}>
                  <input
                    type="checkbox"
                    data-detail-check
                    aria-label={msg("record_detail_check")}
                    checked={props.checked}
                    onChange={(event) => props.onCheck(event.currentTarget.checked)}
                  />
                </Show>
                <span class="rec-method" data-method={row.method}>
                  {row.method}
                </span>
                <span class="min-w-0 flex-1 truncate font-semibold" title={url()}>
                  R{props.index + 1} {(row.path.split("/").findLast(Boolean) ?? "/").slice(0, 256)}
                </span>
                <button
                  type="button"
                  class="icon-btn"
                  data-detail-prev
                  disabled={props.prev === undefined}
                  title={`${msg("record_prev_request")} (↑)`}
                  aria-label={msg("record_prev_request")}
                  onClick={() => select(props.prev)}
                >
                  <Icon name="down" />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  data-detail-next
                  disabled={props.next === undefined}
                  title={`${msg("record_next_request")} (↓)`}
                  aria-label={msg("record_next_request")}
                  onClick={() => select(props.next)}
                >
                  <Icon name="down" />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  data-detail-expand
                  title={expandLabel()}
                  aria-label={expandLabel()}
                  onClick={() => props.onExpand()}
                >
                  <svg
                    aria-hidden="true"
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    fill="none"
                    stroke-width="1.7"
                    stroke-linejoin="round"
                    stroke-linecap="round"
                  >
                    <path
                      d={
                        props.expanded
                          ? "M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5"
                          : "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"
                      }
                    />
                  </svg>
                </button>
              </div>
              <div class="rec-detail-tabs">
                <div role="tablist" aria-label={msg("record_detail")}>
                  <For each={tabs}>
                    {(name, index) => (
                      <button
                        type="button"
                        role="tab"
                        id={`${id}-${name}`}
                        data-record-tab={name}
                        aria-controls={id}
                        aria-selected={tab() === name ? "true" : "false"}
                        tabindex={tab() === name ? 0 : -1}
                        onClick={() => switchTo(name)}
                        onKeyDown={(event) => {
                          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
                            return;
                          event.preventDefault();
                          const offset = event.key === "ArrowLeft" ? -1 : 1;
                          const next =
                            event.key === "Home"
                              ? "general"
                              : event.key === "End"
                                ? "raw"
                                : tabs[(index() + offset + tabs.length) % tabs.length];
                          if (!next) return;
                          switchTo(next);
                          document.getElementById(`${id}-${next}`)?.focus();
                        }}
                      >
                        {msg(`record_${name}`)}
                      </button>
                    )}
                  </For>
                </div>
                <button
                  type="button"
                  class="icon-btn"
                  data-detail-copy
                  title={msg("record_copy_raw")}
                  aria-label={msg("record_copy_raw")}
                  onClick={copy}
                >
                  <Icon name="copy" size={15} />
                </button>
              </div>
              <Show when={notice()}>
                <p role="status" class="px-3 py-1 text-muted">
                  {notice()}
                </p>
              </Show>
              <div
                id={id}
                role="tabpanel"
                aria-labelledby={`${id}-${tab()}`}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: the scrollable tabpanel needs its own keyboard stop for reading raw text.
                tabindex="0"
                ref={content}
                class="rec-detail-data"
              >
                <Switch>
                  <Match when={tab() === "general"}>
                    <General result={props.result} row={row} index={props.index} url={url()} />
                  </Match>
                  <Match when={tab() === "payload" || tab() === "headers"}>
                    <For
                      each={
                        tab() === "payload"
                          ? (["query", "body"] as const)
                          : (["requestHeaders", "responseHeaders"] as const)
                      }
                    >
                      {(field) => (
                        <FieldGroup row={row} field={field} fields={props.result.fields} />
                      )}
                    </For>
                  </Match>
                  <Match when={tab() === "raw"}>
                    <div class="rec-values">
                      <PagedText json text={rawText(row, props.result.origin)} />
                    </div>
                  </Match>
                </Switch>
              </div>
            </>
          );
        }}
      </Show>
    </aside>
  );
};
