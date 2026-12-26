import { type Component, createSignal, For, onSettled, Show, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { VideoSwitches } from "./VideoSwitches";

const sections = ["clear", "clear-recordings"] as const;
type Section = (typeof sections)[number];

export const DataPage: Component = () => {
  const options = useContext(OptionsContext);
  const [confirming, setConfirming] = createSignal<Section | null>(null);
  const [busy, setBusy] = createSignal(false);

  const clear = async (section: Section) => {
    setBusy(true);
    const ok = await options.clearData(section);
    if (options.isClosed()) return;
    setBusy(false);
    setConfirming(null);
    options.toast(
      section === "clear"
        ? msg(ok ? "options_cleared" : "options_clear_failed")
        : msg(ok ? "options_recordings_cleared" : "options_recordings_failed"),
    );
  };

  return (
    <>
      <header class="page-head">
        <h1>{msg("options_nav_data")}</h1>
        <p class="lead">{msg("options_data_lead")}</p>
      </header>
      <div class="work data-box">
        <VideoSwitches onError={() => options.toast(msg("options_video_failed"))} />
        <For each={sections}>
          {(section) => {
            const chats = section === "clear";
            const title = msg(chats ? "options_clear_title" : "options_recordings_title");
            let cancel!: HTMLButtonElement;
            let trigger!: HTMLButtonElement;
            return (
              <div class="sec">
                <div class="sec-head">
                  <h3>{title}</h3>
                </div>
                <p class="hint data-hint">
                  {msg(chats ? "options_clear_hint" : "options_recordings_hint")}
                </p>
                <Show
                  when={confirming() === section}
                  fallback={
                    <button
                      ref={trigger}
                      type="button"
                      class="btn btn-secondary"
                      disabled={busy()}
                      onClick={() => {
                        setConfirming(section);
                        onSettled(() => cancel.focus());
                      }}
                    >
                      <Icon name="trash" size={15} />
                      {title}
                    </button>
                  }
                >
                  <div class="confirm data-confirm" role="alertdialog" aria-label={title}>
                    <p>{msg(chats ? "options_clear_confirm" : "options_recordings_confirm")}</p>
                    <button
                      ref={cancel}
                      type="button"
                      class="btn btn-ghost btn-sm"
                      disabled={busy()}
                      onClick={() => {
                        setConfirming(null);
                        onSettled(() => trigger.focus());
                      }}
                    >
                      {msg("options_cancel")}
                    </button>
                    <button
                      type="button"
                      class="btn btn-danger btn-sm"
                      data-clear-all={chats ? "" : undefined}
                      data-clear-recordings={chats ? undefined : ""}
                      disabled={busy()}
                      onClick={() => void clear(section)}
                    >
                      {msg("options_clear_all")}
                    </button>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </>
  );
};
