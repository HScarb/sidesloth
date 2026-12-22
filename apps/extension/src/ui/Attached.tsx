// What the next message carries besides its text, shown above the input.
import type { AgentTab, Excerpt } from "@sidesloth/core";
import { type Component, For, Show } from "solid-js";
import type { Chat } from "../chat/chat";
import { MAX_PAGES } from "../platform/chat-schema";
import { Icon } from "./Icon";
import { msg } from "./i18n";
import { Initial } from "./TabPicker";

/** The current page, which follows the active tab, then the other tabs. */
export const PageChips: Component<{
  chat: Chat;
  refs: readonly AgentTab[];
  open: boolean;
  setOpen: (open: boolean) => void;
}> = (props) => {
  const state = () => props.chat.state;
  const needsGrant = () => state().access === "needs-grant" || state().access === "denied";
  const title = () => state().target?.title || state().target?.url || msg("current_tab");
  const pageLabel = () => {
    if (needsGrant()) return msg("page_permission");
    if (state().access === "checking") return msg("page_checking");
    if (state().access === "unsupported") return msg("page_unavailable");
    return msg(state().doc.status === "ready" ? "page_ready" : "page_available");
  };
  return (
    <div class="flex max-h-14 min-w-0 flex-wrap gap-1 overflow-y-auto">
      <Show
        when={state().includePage}
        fallback={
          <button
            type="button"
            data-attach
            disabled={state().refs.length >= MAX_PAGES || state().sending}
            class="page-chip gap-1 border-dashed px-2 text-muted hover:bg-hover"
            onClick={() => props.chat.setIncludePage(true)}
          >
            <Icon name="plus" size={12} />
            <span class="truncate">{msg("page_attach", title())}</span>
          </button>
        }
      >
        <div class="page-chip bg-raised">
          <button
            type="button"
            data-page
            class="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pr-1 pl-2 hover:bg-hover"
            aria-expanded={props.open ? "true" : "false"}
            title={title()}
            onClick={() => props.setOpen(!props.open)}
          >
            <Initial url={state().target?.url ?? ""} />
            <span data-page-title class="truncate">
              {title()}
            </span>
            <span
              data-access={state().access}
              class={["shrink-0 text-muted", { "font-medium text-link": needsGrant() }]}
            >
              {pageLabel()}
            </span>
          </button>
          <button
            type="button"
            data-detach
            disabled={state().sending}
            class="grid h-full w-6 shrink-0 place-items-center rounded-r-md border-l border-divider text-muted hover:bg-hover"
            title={msg("page_detach")}
            aria-label={msg("page_detach")}
            onClick={() => {
              props.setOpen(false);
              props.chat.setIncludePage(false);
            }}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      </Show>
      <For each={props.refs}>
        {(ref) => (
          <div data-ref={ref.tabId} class="page-chip max-w-[min(190px,100%)] bg-raised">
            <button
              type="button"
              class="flex h-full min-w-0 items-center gap-1.5 rounded-l-md pr-1 pl-2 hover:bg-hover"
              title={ref.url}
              onClick={() => props.chat.activateRef(ref.tabId)}
            >
              <Initial url={ref.url} />
              <span class="truncate">{ref.title || ref.url}</span>
              <Show when={!ref.loaded}>
                <span class="shrink-0 text-muted">{msg("tabs_load")}</span>
              </Show>
              <Show when={ref.access === "unsupported"}>
                <span class="shrink-0 text-muted">{msg("tabs_unsupported")}</span>
              </Show>
            </button>
            <Show when={ref.access === "needs-grant"}>
              <button
                type="button"
                class="shrink-0 px-1 text-link"
                onClick={() => props.chat.grantRef(ref)}
              >
                {msg("tabs_grant")}
              </button>
            </Show>
            <button
              type="button"
              class="grid h-full w-6 shrink-0 place-items-center rounded-r-md border-l border-divider text-muted hover:bg-hover"
              aria-label={msg("tabs_remove")}
              disabled={state().sending}
              onClick={() => props.chat.removeRef(ref.tabId)}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        )}
      </For>
    </div>
  );
};

export const Excerpts: Component<{ chat: Chat; onCite: (excerpt: Excerpt) => void }> = (props) => {
  const state = () => props.chat.state;
  return (
    <Show when={state().excerpts.length}>
      <ul class="grid max-h-[5.375rem] grid-cols-1 gap-1 overflow-y-auto">
        <For each={state().excerpts}>
          {(excerpt) => (
            <li data-excerpt={excerpt.n} class="page-chip shrink-0 bg-raised">
              <button
                type="button"
                class="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-l-md pr-1 pl-2 text-start hover:bg-hover"
                title={excerpt.text}
                onClick={() => props.onCite(excerpt)}
              >
                <span class="shrink-0 text-muted">{msg("excerpt_label", String(excerpt.n))}</span>
                <span class="min-w-0 flex-1 truncate">{excerpt.text}</span>
                <Show when={excerpt.tabId !== state().target?.tabId}>
                  <span class="max-w-[35%] shrink-0 truncate text-muted">
                    {excerpt.title || excerpt.url}
                  </span>
                </Show>
              </button>
              <button
                type="button"
                class="grid h-full w-6 shrink-0 place-items-center rounded-r-md border-l border-divider text-muted hover:bg-hover"
                aria-label={msg("excerpt_remove", String(excerpt.n))}
                disabled={state().sending}
                onClick={() => props.chat.removeExcerpt(excerpt.n)}
              >
                <Icon name="close" size={12} />
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
};
