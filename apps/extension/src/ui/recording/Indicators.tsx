import { parseUrl } from "@sidesloth/actions/url";
import { type Component, For, Show } from "solid-js";
import type { Chat } from "../../chat/chat";
import type { ActiveRecording, RecordingDraft } from "../../chat/types";
import type { Field } from "../../recording/timeline";
import { Icon } from "../Icon";
import { msg } from "../i18n";

function fieldNames(fields: readonly Field[]) {
  return fields.length
    ? fields.map((field) => msg(`record_${field}`)).join(" · ")
    : msg("record_basic_only");
}

export function pendingConsent(chat: Chat) {
  const { recording, mode, target, includePage } = chat.state;
  if (!recording) return false;
  if (!recording.label) return true;
  return (
    "origin" in recording &&
    (mode !== "agent" ||
      !includePage ||
      recording.tabId !== target?.tabId ||
      parseUrl(target.url ?? "")?.origin !== recording.origin)
  );
}

export const RecordingChip: Component<{
  chat: Chat;
  review: (id: string) => void;
  reselect: () => void;
  live: boolean;
}> = (props) => {
  const preview = (draft: RecordingDraft) => "preview" in draft && draft.preview;
  const title = (draft: RecordingDraft) => {
    if ("network" in draft) {
      if (!draft.label || !draft.indices) return msg("network_expired");
      return msg(
        "network_draft",
        draft.indices.map((index) => `R${index + 1}`).join(", "),
        draft.label,
      );
    }
    if ("id" in draft) {
      if (!draft.indices || !draft.label) return msg("record_review");
      return msg(
        "record_selected",
        draft.indices.map((index) => `R${index + 1}`).join(", "),
        draft.label,
      );
    }
    if (!draft.label) return msg("record_expired");
    if (pendingConsent(props.chat)) return msg("record_mismatch", draft.origin);
    return msg(
      draft.reload ? "record_pending_reload" : "record_pending",
      draft.origin,
      fieldNames(draft.fields),
      draft.label,
    );
  };
  return (
    <Show when={props.chat.state.recording}>
      {(draft) => (
        <aside
          data-record-draft
          class={[
            "flex max-h-[20dvh] items-start gap-1 overflow-auto rounded-lg p-1 text-xs wrap-anywhere",
            "origin" in draft() ? "bg-raised" : "bg-citation text-on-citation",
          ]}
        >
          <div class="min-w-0 flex-1 p-1">
            <p>{title(draft())}</p>
            <Show when={!("origin" in draft())}>
              <button
                type="button"
                data-record-review
                class="text-link underline"
                disabled={props.chat.state.sending || (props.live && "network" in draft())}
                onClick={() => {
                  const value = draft();
                  if ("id" in value) props.review(value.id);
                  if ("network" in value) props.reselect();
                }}
              >
                {msg("network" in draft() ? "network_reselect" : "record_preview")}
              </button>
              <Show when={preview(draft())}>
                {(text) => (
                  <code
                    data-draft-preview
                    class="mt-1 block max-h-12 overflow-auto rounded bg-surface px-1.5 py-1 whitespace-pre-wrap text-ink"
                  >
                    {text()}
                  </code>
                )}
              </Show>
            </Show>
          </div>
          <button
            type="button"
            data-record-remove
            class="icon-btn size-6 shrink-0"
            disabled={props.chat.state.sending}
            aria-label={msg("record_remove")}
            onClick={() => props.chat.removeRecording()}
          >
            <Icon name="close" />
          </button>
        </aside>
      )}
    </Show>
  );
};

export const AgentRecordings: Component<{
  chat: Chat;
  manual: boolean;
  onTakeOver: (item: ActiveRecording) => Promise<void>;
}> = (props) => (
  <Show when={props.chat.state.recordings?.length}>
    <div class="max-h-[25dvh] overflow-auto border-b border-divider bg-raised text-xs wrap-anywhere">
      <For each={props.chat.state.recordings}>
        {(item) => (
          <aside data-record-agent-live class="flex flex-wrap items-center gap-1 px-3 py-1">
            <div class="min-w-28 flex-1">
              <p>
                {item.switching
                  ? msg("record_switching")
                  : `${msg(item.paused ? "record_paused" : "record_agent_live")} · ${item.origin}`}
              </p>
              <p class="text-muted">{fieldNames(item.fields)}</p>
            </div>
            <button
              type="button"
              data-record-takeover
              class="btn-ghost"
              disabled={props.manual || item.switching}
              onClick={() => props.onTakeOver(item)}
            >
              {msg("record_manual")}
            </button>
            <button
              type="button"
              data-record-agent-stop
              class="btn-ghost"
              onClick={() => props.chat.stopRecording(item)}
            >
              {msg("record_stop_agent")}
            </button>
          </aside>
        )}
      </For>
    </div>
  </Show>
);
