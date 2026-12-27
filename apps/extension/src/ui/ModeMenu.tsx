import type { Mode } from "@sidesloth/core";
import { type Component, For } from "solid-js";
import { Icon } from "./Icon";
import { msg } from "./i18n";
import { Popup } from "./Popup";

const MODES = [
  { mode: "qa", label: "mode_qa", hint: "mode_qa_hint", icon: "qa" },
  { mode: "agent", label: "mode_agent", hint: "mode_agent_hint", icon: "agent" },
] as const;

export const ModeMenu: Component<{
  mode: Mode;
  agentLocked: boolean;
  onPick: (mode: Mode) => void;
}> = (props) => {
  const current = () => MODES.find((item) => item.mode === props.mode) ?? MODES[0];
  return (
    <Popup
      kind="mode"
      label={msg("mode_label")}
      title={msg(current().hint)}
      buttonLabel={`${msg("mode_label")}: ${msg(current().label)}`}
      trigger={
        <>
          <Icon name={current().icon} size={13} />
          <span>{msg(current().label)}</span>
        </>
      }
      content={(close) => (
        <For each={MODES}>
          {(item) => {
            const locked = () => item.mode === "agent" && props.agentLocked;
            return (
              <button
                type="button"
                role="menuitemradio"
                data-mode={item.mode}
                tabindex={-1}
                class="menu-item items-start"
                aria-checked={props.mode === item.mode ? "true" : "false"}
                disabled={locked()}
                onClick={() => {
                  close(false);
                  props.onPick(item.mode);
                }}
              >
                <span class="menu-check mt-0.5">
                  <Icon name="check" size={14} />
                </span>
                <span class="grid min-w-0 flex-1 gap-0.5">
                  <span class={["flex items-center gap-1", { "text-muted": locked() }]}>
                    <Icon name={locked() ? "lock" : item.icon} size={13} />
                    {msg(item.label)}
                  </span>
                  <span class="text-xs text-muted">{msg(locked() ? "no_tools" : item.hint)}</span>
                </span>
              </button>
            );
          }}
        </For>
      )}
    />
  );
};
