import {
  type Component,
  createEffect,
  createSignal,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import { browser } from "wxt/browser";
import type { Chat } from "../../chat/chat";
import { connectNetwork } from "../../network/client";
import type { Snapshot } from "../../network/snapshot";
import type { Field } from "../../recording/timeline";
import { Icon } from "../Icon";
import { type MessageKey, msg } from "../i18n";
import { NetworkResults } from "./Results";

function failure(error: unknown): MessageKey {
  const code = error instanceof Error ? error.message : "";
  switch (code) {
    case "offline":
    case "unsupported":
    case "unavailable":
    case "permission":
    case "changed":
      return `network_${code}`;
    default:
      return "network_failed";
  }
}

// After freezing, the draft owns just the port and its expiry callback, not the inspector state.
function connection(windowId: number, chat: Chat, expired: () => void) {
  let lost = expired;
  const client = connectNetwork(windowId, chat.state.conversationId, () => lost());
  return {
    client,
    handOff(token: string) {
      lost = () => chat.expireRecording(token);
    },
  };
}

const NetworkPanel: Component<{ chat: Chat; onClose: () => void; onManual: () => void }> = (
  props,
) => {
  const [origin, setOrigin] = createSignal("");
  const [error, setError] = createSignal<MessageKey>();
  const [result, setResult] = createSignal<{ snapshot: Snapshot; at: number }>();
  const [confirm, setConfirm] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let panel!: HTMLElement;
  let current: ReturnType<typeof connection> | undefined;
  let disposed = false;
  let pending = false;
  let destination = 0;
  // A switch away and back during an asynchronous freeze still revokes that selection.
  createEffect(
    () => props.chat.recordingRecipient()?.recipient,
    () => {
      destination++;
    },
  );

  function release() {
    const old = current;
    current = undefined;
    old?.client.close();
  }
  function reset(reason?: MessageKey) {
    release();
    pending = false;
    setBusy(false);
    setConfirm(false);
    setResult(undefined);
    setOrigin("");
    setError(reason);
  }
  async function inspect() {
    if (pending) return;
    reset();
    pending = true;
    try {
      const { id } = await browser.windows.getCurrent();
      if (disposed) return;
      if (id === undefined) return reset("network_unavailable");
      const source = connection(id, props.chat, () => {
        if (current === source) reset("network_changed");
      });
      current = source;
      const target = await source.client.inspect();
      if (current === source) setOrigin(target.origin);
    } catch (err) {
      if (!disposed) reset(failure(err));
    } finally {
      pending = false;
    }
  }
  onSettled(() => {
    panel.focus();
    const signal = props.chat.draftSignal;
    const close = () => props.onClose();
    signal.addEventListener("abort", close);
    void inspect();
    return () => {
      disposed = true;
      signal.removeEventListener("abort", close);
      release();
    };
  });

  async function read(selected = false) {
    const source = current;
    if (!source || pending) return;
    if (selected) return setConfirm(true);
    setConfirm(false);
    setError(undefined);
    pending = true;
    setBusy(true);
    try {
      const snapshot = await source.client.read();
      if (current === source) setResult({ snapshot, at: Date.now() });
    } catch (err) {
      if (current !== source) return;
      const reason = failure(err);
      if (reason === "network_failed") setError(reason);
      else reset(reason);
    } finally {
      if (current === source) {
        pending = false;
        setBusy(false);
      }
    }
  }
  async function add(indices: number[], fields: Field[], recipient: string, preview: string) {
    const source = current;
    if (!source || pending || confirm() || props.chat.recordingRecipient()?.recipient !== recipient)
      return false;
    const previous = props.chat.state.recording;
    const version = destination;
    pending = true;
    try {
      const token = await source.client.freeze(indices, fields, recipient, preview);
      if (source !== current) return false;
      if (
        version !== destination ||
        previous !== props.chat.state.recording ||
        !props.chat.shareNetwork(token, recipient, indices, preview, source.client.close)
      ) {
        reset("history_recording_rejected");
        return false;
      }
      source.handOff(token);
      current = undefined;
      props.onClose();
      return true;
    } catch {
      return false;
    } finally {
      pending = false;
    }
  }
  return (
    <section
      ref={panel}
      data-network-panel
      role="dialog"
      aria-modal="true"
      aria-label={msg("network_title")}
      tabindex="-1"
      class="history-sheet absolute inset-0 z-50 flex flex-col bg-surface text-[0.8125rem] wrap-anywhere outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
        event.stopPropagation();
        if (confirm()) setConfirm(false);
        else props.onClose();
      }}
    >
      <header class="flex items-center gap-1.5 border-b border-divider px-2 py-2">
        <button
          type="button"
          data-network-back
          class="icon-btn"
          title={msg("history_back")}
          aria-label={msg("history_back")}
          onClick={() => props.onClose()}
        >
          <Icon name="back" />
        </button>
        <h2 class="text-sm font-semibold">{msg("network_title")}</h2>
      </header>
      <Show when={error()}>
        {(key) => (
          <p role="alert" data-network-error={key()} class="px-3 pt-3 text-warn">
            {msg(key())}
          </p>
        )}
      </Show>
      <Show when={confirm()}>
        <div class="flex flex-wrap items-center gap-2 bg-raised p-3" role="alert">
          <p class="grow">{msg("network_reset")}</p>
          <button
            type="button"
            class="btn-ghost"
            data-network-cancel
            onClick={() => setConfirm(false)}
          >
            {msg("cancel")}
          </button>
          <button
            type="button"
            class="btn-primary"
            data-network-confirm
            onClick={() => void read()}
          >
            {msg("network_refresh")}
          </button>
        </div>
      </Show>
      <Switch>
        <Match when={result()} keyed>
          {(loaded) => (
            <Show
              when={loaded.snapshot.rows.length}
              fallback={
                <div class="grid justify-items-start gap-3 p-3">
                  <strong>{origin()}</strong>
                  <p role="status">
                    {msg(loaded.snapshot.omitted ? "network_omitted" : "network_empty")}
                  </p>
                  <button
                    type="button"
                    data-network-refresh
                    class="btn-secondary"
                    disabled={busy()}
                    onClick={() => void read()}
                  >
                    {msg("network_refresh")}
                  </button>
                </div>
              }
            >
              <div class="flex min-h-0 flex-1 flex-col overflow-y-auto" inert={confirm() || busy()}>
                <NetworkResults
                  snapshot={loaded.snapshot}
                  origin={origin()}
                  readAt={loaded.at}
                  chat={props.chat}
                  refreshing={busy()}
                  onRefresh={(selected) => void read(selected)}
                  onAdd={add}
                />
              </div>
            </Show>
          )}
        </Match>
        <Match when={origin()}>
          <div class="grid gap-3 overflow-y-auto p-3">
            <strong>{origin()}</strong>
            <p>{msg("network_notice")}</p>
            <p class="text-xs text-muted">{msg("network_snapshot")}</p>
            <div class="flex justify-end gap-2">
              <button
                type="button"
                class="btn-ghost"
                data-network-cancel
                onClick={() => props.onClose()}
              >
                {msg("cancel")}
              </button>
              <button
                type="button"
                class="btn-primary"
                data-network-read
                disabled={busy()}
                onClick={() => void read()}
              >
                {msg(busy() ? "network_reading" : "network_read")}
              </button>
            </div>
          </div>
        </Match>
        <Match when={error()}>
          <div class="flex flex-wrap gap-2 p-3">
            <Show when={error() !== "network_unsupported"}>
              <button
                type="button"
                data-network-retry
                class="btn-secondary"
                onClick={() => void inspect()}
              >
                {msg("network_retry")}
              </button>
            </Show>
            <button
              type="button"
              data-network-manual
              class="btn-ghost"
              onClick={() => props.onManual()}
            >
              {msg("network_manual")}
            </button>
          </div>
        </Match>
        <Match when={true}>
          <p role="status" class="p-3 text-muted">
            {msg("record_inspecting")}
          </p>
        </Match>
      </Switch>
    </section>
  );
};

export default NetworkPanel;
