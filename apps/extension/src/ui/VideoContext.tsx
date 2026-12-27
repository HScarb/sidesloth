import { clock } from "@sidesloth/core/video";
import { type Component, Show } from "solid-js";
import type { Chat } from "../chat/chat";
import type { VideoDraft } from "../chat/video-draft";
import { Icon } from "./Icon";
import { msg } from "./i18n";

export const VideoContext: Component<{ chat: Chat; video: VideoDraft; recipient: string }> = (
  props,
) => {
  const label = () => {
    const start = props.video.start;
    return start === undefined
      ? msg("video_title")
      : `${msg("video_tab_chapters")} · ${clock(start)}`;
  };
  return (
    <div class="flex min-w-0 items-start gap-1 text-xs" data-video-context>
      <details class="min-w-0 flex-1 rounded-lg bg-raised px-2 py-1">
        <summary class="cursor-pointer truncate" title={props.recipient}>
          {label()}
          <Show when={props.recipient}>
            <span class="text-muted"> · {props.recipient}</span>
          </Show>
        </summary>
        <p class="mt-1 max-h-[20dvh] overflow-auto leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {props.video.text}
        </p>
      </details>
      <button
        type="button"
        class="icon-btn size-6 shrink-0"
        data-remove-video
        disabled={props.chat.state.sending}
        aria-label={msg("video_remove_context")}
        onClick={() => props.chat.removeVideo()}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
};
