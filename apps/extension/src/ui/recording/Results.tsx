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
import type { NetworkRow, Snapshot } from "../../network/snapshot";
import type { Field } from "../../recording/timeline";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import type { Result } from "./client";
import { operation, RequestDetail } from "./RequestDetail";
import { ShareFooter } from "./ShareFooter";
import "./results.css";

function download({ origin, fields, reason, rows }: Result) {
  const json = JSON.stringify({ origin, fields, reason, rows });
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "sidesloth-recording.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const ResultHeader: Component<{ result: Result }> = (props) => {
  let dialog!: HTMLDialogElement;
  return (
    <>
      <div class="rec-origin flex items-center gap-2 px-3 pt-2 text-xs">
        <strong
          class="min-w-0 truncate text-[0.8125rem]"
          title={`${msg("record_start_origin")}: ${props.result.origin}`}
        >
          {props.result.origin}
        </strong>
        <span class="rec-count shrink-0 text-muted">
          {msg("record_request_count", String(props.result.rows.length))}
        </span>
        <button
          type="button"
          class="btn-secondary ml-auto inline-flex shrink-0 items-center gap-1.5 px-2 py-1"
          aria-label={msg("record_export")}
          title={msg("record_export")}
          data-record-export
          onClick={() => dialog.showModal()}
        >
          <svg
            aria-hidden="true"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />
          </svg>
          <span>{msg("record_export")}</span>
        </button>
      </div>
      <div class="mt-1 flex items-start gap-1 px-3 text-xs text-muted">
        <span role="status">{msg(`record_end_${props.result.reason}`)}</span>
        <Show when={props.result.savedId}>
          <span
            title={msg("history_recording_saved")}
            class="ml-auto inline-flex shrink-0 items-center gap-1 [&>svg]:text-success"
          >
            <Icon name="check" size={14} />
            {msg("record_saved")}
          </span>
        </Show>
        <details class="rec-info">
          <summary
            aria-label={msg("record_info")}
            title={msg("record_info")}
            class="cursor-pointer list-none rounded-full text-center"
          >
            i
          </summary>
          <div class="absolute inset-x-3 z-10 mt-1 rounded-lg border border-divider bg-surface p-3 shadow-lg">
            <p>
              {msg("record_start_origin")}: {props.result.origin}
            </p>
            <p>{msg("record_coverage")}</p>
            <p class="text-warn">{msg("record_export_warning")}</p>
          </div>
        </details>
      </div>
      <dialog
        class="m-auto w-[min(25rem,90vw)] rounded-xl border border-divider bg-surface p-4 text-ink shadow-xl backdrop:bg-black/25"
        ref={dialog}
        aria-label={msg("record_export")}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <strong>{msg("record_export_confirm")}</strong>
        <p class="my-2 text-warn">{msg("record_export_warning")}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button type="button" class="btn-ghost" onClick={() => dialog.close()}>
            {msg("cancel")}
          </button>
          <button
            type="button"
            data-confirm-export
            class="btn-primary"
            onClick={() => {
              dialog.close();
              download(props.result);
            }}
          >
            {msg("record_export")}
          </button>
        </div>
      </dialog>
    </>
  );
};

type Props = { result: Result; chat?: Chat | undefined; onShared?: () => void };

type NetworkProps = {
  snapshot: Snapshot;
  origin: string;
  readAt: number;
  chat: Chat;
  refreshing: boolean;
  onRefresh: (selected: boolean) => void;
  onAdd: (
    indices: number[],
    fields: Field[],
    recipient: string,
    preview: string,
  ) => Promise<boolean>;
};

export type NetworkSource = { rows: NetworkRow[]; origin: string; network: NetworkProps };

const NetworkHeader: Component<{ source: NetworkProps; selected: boolean }> = (props) => (
  <>
    <div class="rec-origin flex items-center gap-2 px-3 pt-2 text-xs">
      <strong class="min-w-0 truncate text-[0.8125rem]" title={props.source.origin}>
        {props.source.origin}
      </strong>
      <span class="rec-count shrink-0 text-muted">
        {msg("record_request_count", String(props.source.snapshot.rows.length))}
      </span>
      <button
        type="button"
        class="btn-secondary ml-auto inline-flex shrink-0 items-center gap-1.5 px-2 py-1"
        aria-label={msg("network_refresh")}
        title={msg("network_refresh")}
        data-network-refresh
        disabled={props.source.refreshing}
        onClick={() => props.source.onRefresh(props.selected)}
      >
        <Icon name="refresh" size={15} />
        <span>{msg("network_refresh")}</span>
      </button>
    </div>
    <div class="mt-1 flex items-start gap-1 px-3 text-xs text-muted">
      <span role="status">
        {msg(
          "network_inspector_read",
          new Date(props.source.readAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        )}
      </span>
      <span class="ml-auto">{msg("network_inspector_temporary")}</span>
      <details class="rec-info">
        <summary
          aria-label={msg("network_inspector_info")}
          title={msg("network_inspector_info")}
          class="cursor-pointer list-none rounded-full text-center"
        >
          i
        </summary>
        <div class="absolute inset-x-3 z-10 mt-1 max-h-[50dvh] overflow-auto rounded-lg border border-divider bg-surface p-3 shadow-lg">
          <p>{msg("network_inspector_scope")}</p>
          <p>{msg("network_inspector_expiry")}</p>
          <p class="text-warn">{msg("network_inspector_privacy")}</p>
        </div>
      </details>
    </div>
    <Show when={props.source.snapshot.limited || props.source.snapshot.omitted}>
      <p role="status" class="mt-1 px-3 text-xs text-warn">
        <Show when={props.source.snapshot.limited}>
          {msg("network_inspector_limited", String(props.source.snapshot.rows.length))}{" "}
        </Show>
        <Show when={props.source.snapshot.omitted}>{msg("network_inspector_omitted")}</Show>
      </p>
    </Show>
  </>
);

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

const Pager: Component<{
  page: number;
  size: number;
  count: number;
  move: (page: number) => void;
  resize: (size: number) => void;
}> = (props) => {
  const pages = () => Math.max(1, Math.ceil(props.count / props.size));
  const numbers = createMemo(() => {
    const start = Math.max(1, Math.min(props.page - 2, pages() - 5));
    return Array.from({ length: Math.min(6, pages()) }, (_, i) => start + i);
  });
  const jump = (input: HTMLInputElement) => {
    const n = Number(input.value);
    if (Number.isInteger(n) && n > 0 && n <= pages() && n !== props.page) props.move(n);
    else input.value = String(props.page);
  };
  return (
    <nav class="rec-pager" aria-label={msg("record_timeline")}>
      <span>
        {props.count ? (props.page - 1) * props.size + 1 : 0}–
        {Math.min(props.count, props.page * props.size)} / {props.count}
      </span>
      <select
        aria-label={msg("record_page_size")}
        value={String(props.size)}
        onChange={(e) => props.resize(Number(e.currentTarget.value))}
      >
        <For each={[12, 20, 50]}>
          {(size) => <option value={size}>{msg("record_per_page", String(size))}</option>}
        </For>
      </select>
      <Show when={pages() > 1}>
        <button
          type="button"
          class="icon-btn ml-auto"
          data-record-prev
          disabled={props.page <= 1}
          aria-label={msg("record_previous")}
          onClick={() => props.move(props.page - 1)}
        >
          <Icon name="back" size={15} />
        </button>
        <For each={numbers()}>
          {(n) => (
            <button
              type="button"
              class="rec-page"
              aria-current={props.page === n ? "page" : undefined}
              onClick={() => props.move(n)}
            >
              {n}
            </button>
          )}
        </For>
        <button
          type="button"
          class="icon-btn"
          data-record-next
          disabled={props.page >= pages()}
          aria-label={msg("record_next")}
          onClick={() => props.move(props.page + 1)}
        >
          <Icon name="right" size={15} />
        </button>
        <label class="inline-flex items-center gap-1">
          <span>{msg("record_jump")}</span>
          <input
            data-jump
            inputmode="numeric"
            aria-label={msg("record_jump")}
            value={String(props.page)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => jump(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                e.currentTarget.value = String(props.page);
                e.currentTarget.blur();
              }
            }}
          />{" "}
          / {pages()}
        </label>
      </Show>
    </nav>
  );
};

const emptyFilters = { search: "", method: "", status: "" };

export const RecordingResults: Component<Props> = (props) => <Inspector {...props} />;

// A successful refresh replaces the snapshot and all selection, page and review state together.
export const NetworkResults: Component<NetworkProps> = (props) => (
  <Show when={props.snapshot} keyed>
    {(snapshot) => (
      <Inspector
        result={{ rows: snapshot.rows, origin: props.origin, network: props }}
        chat={props.chat}
      />
    )}
  </Show>
);

const Inspector: Component<Omit<Props, "result"> & { result: Result | NetworkSource }> = (
  props,
) => {
  const rows = () => props.result.rows;
  const recording = () => ("network" in props.result ? undefined : props.result);
  const network = () => ("network" in props.result ? props.result.network : undefined);
  const target = createMemo(() =>
    network() || (recording()?.savedId && !recording()?.detached)
      ? props.chat?.recordingRecipient()
      : null,
  );
  const binding = createMemo(() => target()?.recipient);
  // Reopen the draft's exact selection. Never carry choices across a destination change.
  const [selection, setSelection] = createSignal(() => {
    const id = recording()?.savedId;
    const recipient = binding();
    const draft = id ? props.chat?.state.recording : undefined;
    const indices =
      recipient && draft && "id" in draft && draft.id === id && draft.label === target()?.label
        ? draft.indices
        : undefined;
    return new Set(indices);
  });
  const selected = createMemo(() => [...selection()].sort((a, b) => a - b));
  const choose = (indices: readonly number[], checked: boolean) =>
    setSelection((previous) => {
      const next = new Set(previous);
      for (const index of indices) {
        if (checked) next.add(index);
        else next.delete(index);
      }
      return next;
    });
  const [filters, setFilters] = createSignal(emptyFilters);
  const [size, setSize] = createSignal<number>(() => (network() ? 12 : 20));
  const [page, setPage] = createSignal(1);
  const [current, setCurrent] = createSignal<number>();
  const [expanded, setExpanded] = createSignal(false);
  const split = () => current() !== undefined;
  const origins = createMemo(() =>
    rows().some((r) => r.origin !== undefined && (!network() || r.origin !== props.result.origin)),
  );
  const methods = createMemo(() => {
    const counts = new Map([["", rows().length]]);
    for (const { method } of rows()) counts.set(method, (counts.get(method) ?? 0) + 1);
    return [...counts];
  });
  const matches = createMemo(() => {
    const { search, method, status } = filters();
    const term = search.trim().toLowerCase();
    const indices: number[] = [];
    for (const [i, row] of rows().entries()) {
      if (method && row.method !== method) continue;
      if (
        status &&
        !(typeof row.status === "number"
          ? String(row.status).startsWith(status)
          : row.status === status)
      )
        continue;
      if (term) {
        const query = typeof row.query === "string" ? row.query : "";
        if (!`${row.origin ?? props.result.origin}${row.path}${query}`.toLowerCase().includes(term))
          continue;
      }
      indices.push(i);
    }
    return indices;
  });
  const start = () => (page() - 1) * size();
  const visible = createMemo(() => matches().slice(start(), start() + size()));
  const position = createMemo(() => matches().indexOf(current() ?? -1));
  const checkedCount = createMemo(() => visible().filter((i) => selection().has(i)).length);
  const times = createMemo(() => {
    let from = Infinity,
      end = -Infinity;
    let duration = false;
    for (const i of visible()) {
      const row = rows()[i];
      if (row?.metrics) duration = true;
      if (row?.at === undefined) continue;
      from = Math.min(from, row.at);
      if (row.metrics) end = Math.max(end, row.at + row.metrics.durationMs);
    }
    if (!duration) return null;
    return { from, span: Number.isFinite(end) ? Math.max(1, Math.ceil(end - from)) : 0 };
  });
  let pageCheck: HTMLInputElement | undefined;
  createEffect(
    () => !!target() && checkedCount() > 0 && checkedCount() < visible().length,
    (mixed) => {
      if (pageCheck) pageCheck.indeterminate = mixed;
    },
  );
  let list!: HTMLElement;
  const resetScroll = () => {
    if (list) list.scrollTop = 0;
  };
  const filter = (value: Partial<typeof emptyFilters>) => {
    setFilters({ ...filters(), ...value });
    setPage(1);
    setCurrent(undefined);
    setExpanded(false);
    resetScroll();
  };
  const move = (p: number) => {
    setPage(p);
    if (split()) setCurrent(matches()[(p - 1) * size()]);
    resetScroll();
  };
  const resize = (n: number) => {
    const anchor = split() ? position() : start();
    setSize(n);
    setPage(Math.floor(anchor / n) + 1);
    resetScroll();
  };
  const rowButton = (i: number) => list.querySelector<HTMLButtonElement>(`[data-request="${i}"]`);
  const select = (i: number) => {
    setCurrent(i);
    setPage(Math.floor(matches().indexOf(i) / size()) + 1);
    onSettled(() => {
      rowButton(i)?.scrollIntoView?.({ block: "nearest" });
    });
  };
  const close = () => {
    const i = current();
    setCurrent(undefined);
    setExpanded(false);
    if (i !== undefined)
      onSettled(() => {
        rowButton(i)?.focus();
      });
  };
  return (
    <section
      aria-label={msg(network() ? "network_title" : "record_results")}
      class="rec-results"
      data-record-result={recording()?.reason}
      data-network-results={network() ? true : undefined}
      onKeyDown={(e) => {
        if (e.isComposing || e.defaultPrevented || e.key !== "Escape" || !split()) return;
        e.stopPropagation();
        close();
      }}
    >
      <Show when={recording()}>{(result) => <ResultHeader result={result()} />}</Show>
      <Show when={network()}>
        {(source) => <NetworkHeader source={source()} selected={!!selected().length} />}
      </Show>
      <Show when={rows().length} fallback={<p class="p-3 text-muted">{msg("record_empty")}</p>}>
        <div class="rec-filters">
          <label class="picker-search m-0 w-full">
            <Icon name="search" size={15} />
            <input
              type="search"
              data-record-search
              placeholder={msg("record_search")}
              aria-label={msg("record_search")}
              value={filters().search}
              onInput={(e) => filter({ search: e.currentTarget.value })}
            />
          </label>
          <fieldset class="rec-methods" aria-label={msg("record_method")}>
            <For each={methods()}>
              {([method, count]) => (
                <button
                  type="button"
                  data-record-method={method}
                  aria-pressed={filters().method === method ? "true" : "false"}
                  onClick={() => filter({ method })}
                >
                  {method || msg("options_filter_all")} <span>{count}</span>
                </button>
              )}
            </For>
          </fieldset>
          <select
            aria-label={msg("record_status")}
            data-record-status
            value={filters().status}
            onChange={(e) => filter({ status: e.currentTarget.value })}
          >
            <option value="">{msg("record_status")}</option>
            <For each={[1, 2, 3, 4, 5]}>{(n) => <option value={n}>{n}xx</option>}</For>
            <option value="failed">{msg("record_failed")}</option>
            <option value="incomplete">{msg("record_incomplete")}</option>
          </select>
        </div>
        <div
          class={[
            "rec-workspace",
            {
              "is-split": split(),
              "is-full": expanded(),
              "has-times": !!times(),
            },
          ]}
        >
          <section class="rec-list" ref={list} aria-label={msg("record_timeline")}>
            <div class="rec-line rec-head">
              <Show when={target()}>
                <label class="rec-check" title={msg("record_select_page")}>
                  <input
                    data-select-page
                    type="checkbox"
                    aria-label={msg("record_select_page")}
                    disabled={!visible().length}
                    checked={!!visible().length && checkedCount() === visible().length}
                    ref={pageCheck}
                    onChange={(e) => choose(visible(), e.currentTarget.checked)}
                  />
                </label>
              </Show>
              <div class="rec-cells">
                <span>{msg("record_name")}</span>
                <span>{msg("record_method")}</span>
                <span>{msg("record_status")}</span>
                <Show when={times()}>
                  {(t) => (
                    <>
                      <span class="text-end">{msg("record_duration")}</span>
                      <span class="rec-water flex justify-between gap-1">
                        <span class="truncate">{msg("record_waterfall")}</span>
                        <span>{t().span ? formatTime(t().span) : "—"}</span>
                      </span>
                    </>
                  )}
                </Show>
              </div>
            </div>
            <For
              each={visible()}
              fallback={
                <div class="p-5 text-center text-muted">
                  <p>{msg("record_no_matches")}</p>
                  <button type="button" class="btn-ghost" onClick={() => filter(emptyFilters)}>
                    {msg("record_reset_filters")}
                  </button>
                </div>
              }
            >
              {(i) => (
                <Show when={rows()[i]}>
                  {(item) => {
                    const row = item;
                    const origin = () => row().origin ?? props.result.origin;
                    const name = () => {
                      const path = row().path;
                      const end = path.endsWith("/") ? path.length - 1 : path.length;
                      return path.slice(path.lastIndexOf("/", end - 1) + 1, end) || "/";
                    };
                    const title = () => {
                      const { method, path, at } = row();
                      return `R${i + 1} ${method} ${origin()}${path.slice(0, 256)}${at === undefined ? "" : ` · +${at.toFixed(1)} ms`}`;
                    };
                    const step = () => {
                      const r = row();
                      return r.phase !== undefined &&
                        (r.segment !== undefined || r.step !== undefined)
                        ? operation(r)
                        : undefined;
                    };
                    const bar = () => {
                      const { at, metrics } = row();
                      return at !== undefined && metrics
                        ? { at, duration: metrics.durationMs }
                        : null;
                    };
                    const status = () => row().status;
                    return (
                      <div
                        class={[
                          "rec-line",
                          {
                            "is-current": current() === i,
                            "is-error": status() === "failed" || Number(status()) >= 400,
                          },
                        ]}
                      >
                        <Show when={target()}>
                          <label class="rec-check">
                            <input
                              type="checkbox"
                              data-share-request={i}
                              aria-label={title()}
                              checked={selection().has(i)}
                              onChange={(e) => choose([i], e.currentTarget.checked)}
                            />
                          </label>
                        </Show>
                        <button
                          type="button"
                          data-request={i}
                          class="rec-cells"
                          title={title()}
                          aria-current={current() === i ? "true" : "false"}
                          onClick={() => select(i)}
                        >
                          <span class="rec-name">
                            <span class="min-w-0">
                              <span class="block truncate" dir="ltr">
                                {name().slice(0, 256)}
                                <Show when={typeof row().query === "string"}>
                                  <span class="text-muted">
                                    {String(row().query).slice(0, 128)}
                                  </span>
                                </Show>
                              </span>
                              <Show when={origins()}>
                                <span class="block truncate text-xs text-muted" dir="ltr">
                                  {origin()}
                                </span>
                              </Show>
                              <Show when={step()}>
                                {(label) => (
                                  <span class="block truncate text-xs text-muted" title={label()}>
                                    {label()}
                                  </span>
                                )}
                              </Show>
                            </span>
                          </span>
                          <span class="rec-method" data-method={row().method}>
                            {row().method}
                          </span>
                          <span class="rec-status" data-status={String(status()).slice(0, 1)}>
                            {typeof status() === "number"
                              ? status()
                              : status() === "failed"
                                ? msg("record_failed")
                                : msg("record_incomplete")}
                          </span>
                          <Show when={times()}>
                            {(t) => (
                              <>
                                <span class="truncate text-end text-xs text-muted">
                                  {row().metrics ? formatTime(row().metrics?.durationMs ?? 0) : "—"}
                                </span>
                                <span class="rec-water" data-waterfall>
                                  <Show when={bar()}>
                                    {(m) => (
                                      <i
                                        style={{
                                          left: `${(100 * (m().at - t().from)) / t().span}%`,
                                          width: `${(100 * m().duration) / t().span}%`,
                                        }}
                                      />
                                    )}
                                  </Show>
                                </span>
                              </>
                            )}
                          </Show>
                        </button>
                      </div>
                    );
                  }}
                </Show>
              )}
            </For>
          </section>
          <Show when={split()}>
            <RequestDetail
              result={props.result}
              index={current() ?? 0}
              expanded={expanded()}
              onExpand={() => setExpanded(!expanded())}
              onClose={close}
              prev={matches()[position() - 1]}
              next={matches()[position() + 1]}
              onSelect={select}
              checked={target() ? selection().has(current() ?? -1) : undefined}
              onCheck={(checked) => choose([current() ?? 0], checked)}
            />
          </Show>
        </div>
        <Pager page={page()} size={size()} count={matches().length} move={move} resize={resize} />
        <Show when={target()}>
          {(to) => (
            <Show when={props.chat}>
              {(chat) => (
                <ShareFooter
                  result={props.result}
                  chat={chat()}
                  recipient={to().recipient}
                  label={to().label}
                  selected={selected()}
                  matches={matches()}
                  current={current()}
                  onSelect={(indices) => setSelection(new Set(indices))}
                  onShared={() => props.onShared?.()}
                />
              )}
            </Show>
          )}
        </Show>
      </Show>
    </section>
  );
};
function formatTime(ms: number) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}
export default Results;
