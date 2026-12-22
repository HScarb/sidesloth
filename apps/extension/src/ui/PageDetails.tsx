import type { Citation } from "@sidesloth/core";
import type { Chunk } from "@sidesloth/perception";
import { type Component, Match, Show, Switch } from "solid-js";
import type { Chat } from "../chat/chat";
import { type MessageKey, msg } from "./i18n";
import { PageOutline } from "./PageOutline";

const docText: Record<string, MessageKey> = {
  empty: "read_empty",
  navigated: "read_navigated",
  ad: "read_ad",
  "injection-failed": "read_failed",
  timeout: "error_tab_timeout",
  unsupported: "unsupported",
};

export const PageDetails: Component<{ chat: Chat; onCite: (citation: Citation) => void }> = (
  props,
) => {
  const state = () => props.chat.state;
  const ready = () => {
    const doc = state().doc;
    return doc.status === "ready" ? doc.snapshot : null;
  };
  const failed = () => {
    const doc = state().doc;
    return doc.status === "failed" ? doc.reason : null;
  };
  const pick = (chunk: Chunk) => {
    const snapshot = ready();
    if (snapshot)
      props.onCite({
        label: 0,
        url: snapshot.doc.url,
        snapshotId: snapshot.doc.snapshotId,
        chunkId: chunk.id,
        anchor: chunk.anchor,
        excerpt: chunk.text.slice(0, 200),
      });
  };
  const statusText = () => {
    const access = state().access;
    return msg(access === "needs-grant" ? "needs_grant" : access);
  };
  return (
    <section
      role="dialog"
      data-page-details
      aria-label={msg("current_tab")}
      class="page-pop absolute inset-x-3 bottom-[calc(100%-36px)] z-10 grid max-h-[62dvh] grid-cols-1 gap-2 overflow-y-auto rounded-xl border border-divider bg-input p-3 text-[0.8125rem] shadow-lg"
    >
      <h3 class="text-sm font-semibold wrap-anywhere">
        {state().target?.title || msg("current_tab")}
      </h3>
      <p class="-mt-1 truncate text-xs text-muted" title={state().target?.url ?? ""}>
        {state().target?.url}
      </p>
      <div class="grid grid-cols-1 gap-2" data-doc={state().doc.status} aria-live="polite">
        <p>{statusText()}</p>
        <Switch>
          <Match
            when={
              state().doc.status === "no-access" ||
              state().access === "needs-grant" ||
              state().access === "denied"
            }
          >
            <Show when={state().target?.url} fallback={<p>{msg("click_toolbar")}</p>}>
              <button
                type="button"
                data-grant
                class="btn-primary justify-self-start py-1"
                onClick={() => props.chat.grant()}
              >
                {msg("grant_site")}
              </button>
            </Show>
          </Match>
          <Match when={state().doc.status === "reading"}>
            <p>{msg("reading")}</p>
          </Match>
          <Match when={ready()}>
            {(snapshot) => (
              <>
                <p>{msg("read_done", String(snapshot().doc.chunks.length))}</p>
                <Show when={snapshot().doc.truncated}>
                  <p>{msg("read_truncated")}</p>
                </Show>
                <PageOutline chunks={snapshot().doc.chunks} onPick={pick} />
              </>
            )}
          </Match>
          <Match when={state().access === "granted"}>
            <Show when={failed()}>
              {(reason) => <p>{msg(docText[reason()] ?? "read_failed")}</p>}
            </Show>
            <button
              type="button"
              class="btn-secondary justify-self-start py-1"
              onClick={() => props.chat.read()}
            >
              {msg("read_page")}
            </button>
          </Match>
        </Switch>
      </div>
    </section>
  );
};
