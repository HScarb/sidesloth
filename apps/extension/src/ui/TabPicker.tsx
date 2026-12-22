import type { AgentTab } from "@sidesloth/core";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import type { Chat } from "../chat/chat";
import { MAX_PAGES } from "../platform/chat-schema";
import { Icon } from "./Icon";
import { msg } from "./i18n";

const ROW = 48;
export type Picker = { start: number; query: string };

export function mention(input: HTMLTextAreaElement) {
  const end = input.selectionStart;
  const match = /(^|\s)[@＠](\S*)$/.exec(input.value.slice(0, end));
  if (!match) return null;
  const query = match[2] ?? "";
  return { start: end - query.length - 1, query };
}

function host(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export const Initial: Component<{ url: string }> = (props) => (
  <span
    aria-hidden="true"
    class="grid size-4 shrink-0 place-items-center rounded bg-tag text-[0.625rem] font-semibold text-on-tag"
  >
    {host(props.url).split(".").slice(-2)[0]?.charAt(0).toUpperCase()}
  </span>
);

export const TabPicker: Component<{
  chat: Chat;
  picker: Picker;
  count: number;
  input: HTMLTextAreaElement;
  close: (selected?: boolean) => void;
}> = (props) => {
  let list!: HTMLDivElement;
  let search: HTMLInputElement | undefined;
  const [tabs, setTabs] = createSignal<AgentTab[] | null>(null);
  const [filter, setFilter] = createSignal("");
  const [top, setTop] = createSignal(0);
  const multi = () => props.picker.start < 0;
  const query = () => (multi() ? filter() : props.picker.query).toLowerCase();
  const current = (tab: AgentTab) => tab.tabId === props.chat.state.target?.tabId;
  const checked = (tab: AgentTab) =>
    current(tab)
      ? props.chat.state.includePage
      : props.chat.state.refs.some((ref) => ref.tabId === tab.tabId);
  const full = () => props.count >= MAX_PAGES;
  const disabled = (tab: AgentTab) => tab.access === "unsupported" || (full() && !checked(tab));
  const searchable = createMemo(
    () =>
      new Map((tabs() ?? []).map((tab) => [tab, `${tab.title.toLowerCase()} ${host(tab.url)}`])),
  );
  const ordered = createMemo(() => {
    const active = props.chat.state.target?.tabId;
    const group = (tab: AgentTab) =>
      tab.tabId === active ? 0 : tab.access === "unsupported" ? 2 : 1;
    return [...(tabs() ?? [])].sort((first, second) => group(first) - group(second));
  });
  const rows = createMemo(() => {
    const term = query();
    return term ? ordered().filter((tab) => searchable().get(tab)?.includes(term)) : ordered();
  });
  const [index, setIndex] = createSignal(() =>
    rows().findIndex((tab) => !disabled(tab) && (multi() || !checked(tab))),
  );
  const first = () => Math.max(0, Math.floor(top() / ROW) - 2);
  const visible = createMemo(() => rows().slice(first(), first() + 11));
  const pick = (tab: AgentTab) => {
    if (disabled(tab)) return;
    void props.chat.toggleRef(tab);
    if (!multi()) props.close(true);
    else search?.focus();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.target !== props.input && event.target !== search && event.key !== "Escape") return;
    if (event.isComposing || event.keyCode === 229 || event.shiftKey) return;
    const choices = rows();
    if (event.key === "Escape") props.close();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      let next = index();
      for (let count = 0; count < choices.length; count++) {
        next = (next + step + choices.length) % choices.length;
        const tab = choices[next];
        if (tab && !disabled(tab)) {
          setIndex(next);
          break;
        }
      }
    } else if (event.key === "Enter") {
      const tab = choices[index()];
      if (tab) pick(tab);
      else if (!multi() && tabs() && !choices.length) return;
    } else return;
    event.stopPropagation();
    event.preventDefault();
  };
  createEffect(
    () => [query(), index()] as const,
    ([, position], previous) => {
      const start = Math.max(0, position) * ROW;
      if (previous?.[0] !== query() || start < list.scrollTop) list.scrollTop = start;
      else if (start + ROW > list.scrollTop + list.clientHeight)
        list.scrollTop = start + ROW - list.clientHeight;
      setTop(list.scrollTop);
    },
  );
  onSettled(() => {
    const controller = new AbortController();
    void props.chat.listRefs(controller.signal).then((result) => {
      if (!controller.signal.aborted) setTabs(result);
    });
    search?.focus();
    document.addEventListener("keydown", keydown, true);
    return () => {
      controller.abort();
      document.removeEventListener("keydown", keydown, true);
    };
  });
  return (
    <div
      data-picker
      class="page-pop absolute inset-x-3 bottom-[calc(100%-36px)] z-20 rounded-xl border border-divider bg-input p-1 text-[0.8125rem] shadow-lg"
    >
      <div class="flex h-9 items-center gap-2 border-b border-divider px-2">
        <Icon name="search" size={14} />
        <Show
          when={multi()}
          fallback={
            <span class="truncate">
              {msg("tabs_add")} · @{props.picker.query}
            </span>
          }
        >
          <input
            ref={search}
            class="min-w-0 flex-1 border-0 outline-none"
            aria-label={msg("tabs_search")}
            placeholder={msg("tabs_search")}
            onInput={(event) => setFilter(event.currentTarget.value)}
          />
        </Show>
      </div>
      <div
        role="menu"
        aria-label={msg("tabs_add")}
        ref={list}
        class="max-h-[min(288px,40dvh)] overflow-y-auto"
        onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      >
        <Show when={tabs() && !rows().length}>
          <p class="p-2 text-muted">{msg("tabs_empty")}</p>
        </Show>
        <div style={{ height: `${rows().length * ROW}px`, "padding-top": `${first() * ROW}px` }}>
          <For each={visible()}>
            {(tab, offset) => (
              <button
                type="button"
                role="menuitemcheckbox"
                data-tab={tab.tabId}
                tabindex={-1}
                aria-checked={checked(tab) ? "true" : "false"}
                disabled={disabled(tab)}
                class={[
                  "menu-item h-12 disabled:opacity-50",
                  { "bg-hover": index() === first() + offset() },
                ]}
                title={tab.url}
                onClick={() => pick(tab)}
              >
                <span class="menu-check">
                  <Icon name="check" size={13} />
                </span>
                <Initial url={tab.url} />
                <span class="grid min-w-0 flex-1 leading-5">
                  <span class="truncate font-medium">{tab.title || tab.url}</span>
                  <span class="truncate text-xs text-muted">
                    {host(tab.url)}
                    {current(tab) ? ` · ${msg("current_tab")}` : ""}
                  </span>
                </span>
                <span class="menu-why">
                  <Show when={tab.access === "needs-grant"}>
                    <Icon name="lock" size={12} />
                    {msg("page_permission")}
                  </Show>
                  <Show when={tab.access === "unsupported"}>{msg("tabs_unsupported")}</Show>
                  <Show when={!tab.loaded && tab.access === "granted"}>{msg("tabs_load")}</Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="flex justify-between gap-2 border-t border-divider px-2 py-1 text-xs text-muted">
        <span>{msg("tabs_keys")}</span>
        <span class="shrink-0">
          {full() ? msg("tabs_limit") : ""} {props.count} / {MAX_PAGES}
        </span>
      </div>
    </div>
  );
};
