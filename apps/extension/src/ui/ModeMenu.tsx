// The mode menu at the start of the composer toolbar: a dropdown instead of a
// segmented switch so the model name keeps its room in a narrow panel.
// It opens upward like the model menu; Escape closes back to the button.
import type { Mode } from "@sidesloth/core";
import { type Component, createSignal, For, onSettled, Show } from "solid-js";
import { Icon } from "./Icon";
import { msg } from "./i18n";

const MODES = [
  { mode: "qa", label: "mode_qa", hint: "mode_qa_hint", icon: "qa" },
  { mode: "agent", label: "mode_agent", hint: "mode_agent_hint", icon: "agent" },
] as const;

export const ModeMenu: Component<{
  mode: Mode;
  /** Agent needs tool calls; when the model has none, Agent is shown locked. */
  agentLocked: boolean;
  onPick: (mode: Mode) => void;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement;
  let menu: HTMLDivElement | undefined;
  let wrapper!: HTMLSpanElement;

  const current = () => MODES.find((item) => item.mode === props.mode) ?? MODES[0];
  const items = () => [
    ...(menu?.querySelectorAll<HTMLButtonElement>("[data-mode]:not(:disabled)") ?? []),
  ];
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.focus();
  };
  const show = (byKeyboard: boolean) => {
    setOpen(true);
    onSettled(() => {
      if (byKeyboard)
        (menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus();
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && at >= 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      list[(at + step + list.length) % list.length]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  onSettled(() => {
    const outside = (event: PointerEvent) => {
      if (open() && event.target instanceof Node && !wrapper.contains(event.target)) close(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  });

  return (
    <span class="relative flex shrink-0" ref={wrapper}>
      <button
        type="button"
        ref={trigger}
        data-mode-menu
        class="model-trigger"
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        aria-label={`${msg("mode_label")}: ${msg(current().label)}`}
        title={msg(current().hint)}
        onClick={(event) => (open() ? close(false) : show(event.detail === 0))}
        onKeyDown={(event) => {
          if (!open() && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            show(true);
          }
        }}
      >
        <Icon name={current().icon} size={13} />
        <span>{msg(current().label)}</span>
        <Icon name="down" size={13} />
      </button>
      <Show when={open()}>
        <div
          ref={menu}
          role="menu"
          aria-label={msg("mode_label")}
          class="model-menu"
          onKeyDown={onKeyDown}
        >
          <For each={MODES}>
            {(item) => {
              const locked = () => item.mode === "agent" && props.agentLocked;
              return (
                <button
                  type="button"
                  role="menuitemradio"
                  data-mode={item.mode}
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
        </div>
      </Show>
    </span>
  );
};
