import type { AgentTab } from "@sidesloth/core";
import {
  type Component,
  type ComponentProps,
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

/** start is -1 for the + menu, which has its own search and stays open for several tabs. */
export type Picker = { start: number; query: string; compare?: (tab: AgentTab) => void };
export type PickerAction = {
  id: string;
  icon: ComponentProps<typeof Icon>["name"];
  label: string;
  /** Why it cannot be used now; "" when it can. */
  reason: string;
  run: () => void;
};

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

/** From the browser's own store of icons: the site gets no request. */
export const SiteIcon: Component<{ url: string }> = (props) => (
  <img
    alt=""
    class="site-icon"
    width="16"
    height="16"
    src={`/_favicon/?pageUrl=${encodeURIComponent(props.url)}&size=32`}
  />
);

export const TabPicker: Component<{
  chat: Chat;
  picker: Picker;
  count: number;
  input: HTMLTextAreaElement;
  actions: readonly PickerAction[];
  close: (selected?: boolean) => void;
}> = (props) => {
  let list!: HTMLDivElement;
  let search: HTMLInputElement | undefined;
  const [tabs, setTabs] = createSignal<AgentTab[] | null>(null);
  const [filter, setFilter] = createSignal("");
  const [top, setTop] = createSignal(0);
  const multi = () => props.picker.start < 0;
  const row = () => (multi() ? 38 : 48);
  const actions = () => (multi() && !props.picker.compare ? props.actions : []);
  const query = () => (multi() ? filter() : props.picker.query).toLowerCase();
  const current = (tab: AgentTab) => tab.tabId === props.chat.state.target?.tabId;
  const checked = (tab: AgentTab) =>
    current(tab)
      ? props.chat.state.includePage
      : props.chat.state.refs.some((ref) => ref.tabId === tab.tabId);
  const full = () => props.count >= MAX_PAGES;
  const disabled = (tab: AgentTab) =>
    tab.access === "unsupported" || (checked(tab) ? !!props.picker.compare : full());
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
  const first = () => Math.max(0, Math.floor(top() / row()) - 2);
  const visible = createMemo(() => rows().slice(first(), first() + 11));
  const pick = (tab: AgentTab) => {
    if (disabled(tab)) return;
    setIndex(rows().indexOf(tab));
    if (props.picker.compare) return props.picker.compare(tab);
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
      const total = choices.length + actions().length;
      let next = index();
      for (let count = 0; count < total; count++) {
        next = (next + step + total) % total;
        const tab = choices[next];
        if (tab ? !disabled(tab) : !actions()[next - choices.length]?.reason) {
          setIndex(next);
          break;
        }
      }
    } else if (event.key === "Enter") {
      const tab = choices[index()];
      const action = actions()[index() - choices.length];
      if (tab) pick(tab);
      else if (action) action.run();
      else if (!multi() && tabs() && !choices.length) return;
    } else return;
    event.stopPropagation();
    event.preventDefault();
  };
  createEffect(
    () => [query(), index()] as const,
    ([, position], previous) => {
      if (position >= rows().length && previous?.[0] === query()) return;
      const start = Math.max(0, position) * row();
      if (previous?.[0] !== query() || start < list.scrollTop) list.scrollTop = start;
      else if (start + row() > list.scrollTop + list.clientHeight)
        list.scrollTop = start + row() - list.clientHeight;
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
      class={[
        "page-pop absolute z-20 rounded-xl border border-divider bg-input p-1 text-[0.8125rem] shadow-lg",
        multi()
          ? "bottom-[calc(100%+6px)] left-0 w-[min(312px,100%)]"
          : "inset-x-3 bottom-[calc(100%-36px)]",
      ]}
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
          <span class="shrink-0 text-xs text-muted tabular-nums">
            {props.count} / {MAX_PAGES}
          </span>
        </Show>
      </div>
      <div
        role="menu"
        aria-label={msg("tabs_add")}
        ref={list}
        class={[
          "overflow-y-auto overscroll-contain",
          multi() ? "mt-1 max-h-[min(285px,calc(100dvh-230px))]" : "max-h-[min(288px,40dvh)]",
        ]}
        onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      >
        <Show when={tabs() && !rows().length}>
          <p class="p-2 text-muted">{msg("tabs_empty")}</p>
        </Show>
        <div
          style={{ height: `${rows().length * row()}px`, "padding-top": `${first() * row()}px` }}
        >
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
                  "menu-item disabled:opacity-50",
                  multi() ? "h-[38px] gap-2.5" : "h-12",
                  { "bg-hover": index() === first() + offset() },
                ]}
                title={tab.url}
                onClick={() => pick(tab)}
              >
                <Show when={!multi()}>
                  <span class="menu-check">
                    <Icon name="check" size={13} />
                  </span>
                </Show>
                <SiteIcon url={tab.url} />
                <span class="grid min-w-0 flex-1 leading-5">
                  <span class={["truncate", { "font-medium": !multi() }]}>
                    {tab.title || tab.url}
                  </span>
                  <Show when={!multi()}>
                    <span class="truncate text-xs text-muted">
                      {host(tab.url)}
                      {current(tab) ? ` · ${msg("current_tab")}` : ""}
                    </span>
                  </Show>
                </span>
                <span class="menu-why">
                  <Show when={tab.access === "needs-grant"}>
                    <Icon name="lock" size={12} />
                    {msg("page_permission")}
                  </Show>
                  <Show when={tab.access === "unsupported"}>{msg("tabs_unsupported")}</Show>
                  <Show when={!tab.loaded && tab.access === "granted"}>{msg("tabs_load")}</Show>
                  <Show when={multi() && current(tab) && tab.access !== "unsupported"}>
                    {msg("current_tab")}
                  </Show>
                  <Show when={multi() && full() && !checked(tab) && tab.access !== "unsupported"}>
                    {msg("tabs_full")}
                  </Show>
                </span>
                <Show when={multi()}>
                  <span class="menu-box">
                    <Icon name="check" size={12} />
                  </span>
                </Show>
              </button>
            )}
          </For>
        </div>
      </div>
      <Show
        when={multi()}
        fallback={
          <div class="flex justify-between gap-2 border-t border-divider px-2 py-1 text-xs text-muted">
            <span>{msg("tabs_keys")}</span>
            <span class="shrink-0">
              {full() ? msg("tabs_limit") : ""} {props.count} / {MAX_PAGES}
            </span>
          </div>
        }
      >
        <Show when={actions().length}>
          <div class="menu-sep mx-2" />
        </Show>
        <For each={actions()} keyed={(action) => action.id}>
          {(action, offset) => (
            <button
              type="button"
              data-action={action().id}
              tabindex={-1}
              disabled={!!action().reason}
              class={[
                "menu-item h-[38px] gap-2.5 disabled:opacity-50",
                { "bg-hover": index() === rows().length + offset() },
              ]}
              onClick={() => action().run()}
            >
              <Icon name={action().icon} />
              <span class="flex-1 truncate">{action().label}</span>
              <span class="menu-why">{action().reason}</span>
            </button>
          )}
        </For>
      </Show>
    </div>
  );
};
