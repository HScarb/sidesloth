import { type Component, createSignal, For, onSettled } from "solid-js";
import { type MessageKey, msg } from "../ui/i18n";
import {
  loadVideoSettings,
  updateVideoSettings,
  type VideoSettings,
  watchVideoSettings,
} from "../video/storage";

const SWITCHES: { name: keyof VideoSettings; label: MessageKey }[] = [
  { name: "auto", label: "options_video_auto" },
  { name: "youtube", label: "options_video_youtube" },
  { name: "bilibili", label: "options_video_bilibili" },
  { name: "x", label: "options_video_x" },
];

/** Changes apply at once; the box on a video page writes the same settings. */
export const VideoSwitches: Component<{ onError: () => void }> = (props) => {
  const [settings, setSettings] = createSignal<VideoSettings | null>(null);
  onSettled(() => {
    const stop = watchVideoSettings(setSettings);
    void loadVideoSettings().then(setSettings);
    return stop;
  });
  const toggle = (name: keyof VideoSettings) => {
    const current = settings();
    if (current) updateVideoSettings({ [name]: !current[name] }).catch(() => props.onError());
  };

  return (
    <div class="sec">
      <div class="sec-head">
        <h3>{msg("options_video_title")}</h3>
      </div>
      <p class="hint data-hint">{msg("options_video_hint")}</p>
      <For each={SWITCHES}>
        {(item) => (
          <div>
            <button
              type="button"
              class="switch"
              role="switch"
              data-video-switch={item.name}
              aria-describedby={item.name === "x" ? "video-x-hint" : undefined}
              aria-checked={settings()?.[item.name] ? "true" : "false"}
              disabled={!settings()}
              onClick={() => toggle(item.name)}
            >
              <span class="track" />
              {msg(item.label)}
            </button>
          </div>
        )}
      </For>
      <p id="video-x-hint" class="hint">
        {msg("options_video_x_hint")}
      </p>
    </div>
  );
};
