import { type Component, createSignal, Show, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { VideoSwitches } from "./VideoSwitches";

/** "Conversations and data": the video summary switches, and deleting everything kept. */
export const DataPage: Component = () => {
  const options = useContext(OptionsContext);
  const [confirming, setConfirming] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  const clear = async () => {
    setBusy(true);
    const ok = await options.clearChats();
    if (options.isClosed()) return;
    setBusy(false);
    setConfirming(false);
    options.toast(msg(ok ? "options_cleared" : "options_clear_failed"));
  };

  return (
    <>
      <header class="page-head">
        <h1>{msg("options_nav_data")}</h1>
        <p class="lead">{msg("options_data_lead")}</p>
      </header>
      <div class="work data-box">
        <VideoSwitches onError={() => options.toast(msg("options_video_failed"))} />
        <div class="sec">
          <div class="sec-head">
            <h3>{msg("options_clear_title")}</h3>
          </div>
          <p class="hint data-hint">{msg("options_clear_hint")}</p>
          <Show
            when={confirming()}
            fallback={
              <button type="button" class="btn btn-secondary" onClick={() => setConfirming(true)}>
                <Icon name="trash" size={15} />
                {msg("options_clear_title")}
              </button>
            }
          >
            <div
              class="confirm data-confirm"
              role="alertdialog"
              aria-label={msg("options_confirm")}
            >
              <p>{msg("options_clear_confirm")}</p>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                onClick={() => setConfirming(false)}
              >
                {msg("options_cancel")}
              </button>
              <button
                type="button"
                class="btn btn-danger btn-sm"
                data-clear-all
                disabled={busy()}
                onClick={() => void clear()}
              >
                {msg("options_clear_all")}
              </button>
            </div>
          </Show>
        </div>
      </div>
    </>
  );
};
