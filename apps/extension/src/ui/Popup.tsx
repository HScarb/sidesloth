import type { JSX } from "@solidjs/web";
import { type Component, createSignal, createUniqueId, onSettled, Show } from "solid-js";
import { Icon } from "./Icon";

export type MenuControls = { open(byKeyboard: boolean): void; focus(): void };
type Close = (restoreFocus?: boolean) => void;

/** Keep placement, dismissal and focus ownership identical in the toolbar and settings. */
export const Popup: Component<{
  id?: string;
  kind: "mode" | "model" | "language" | "quick" | "record";
  onOpen?: () => void;
  label: string;
  buttonLabel?: string;
  title?: string;
  disabled?: boolean;
  controls?: (controls: MenuControls) => void;
  trigger: JSX.Element;
  content: (close: Close, keyboard: boolean) => JSX.Element;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const panelId = createUniqueId();
  let button!: HTMLButtonElement;
  let keyboard = false;
  const show = (byKeyboard: boolean) => {
    props.onOpen?.();
    keyboard = byKeyboard;
    setOpen(true);
  };
  const close: Close = (restore = true) => {
    setOpen(false);
    if (restore) button.focus({ preventScroll: true });
  };
  onSettled(() => {
    props.controls?.({ open: show, focus: () => button.focus() });
  });
  const role = () => (props.kind === "model" ? "dialog" : "menu");
  const Surface: Component = () => {
    let panel!: HTMLDivElement;
    const items = () => [
      ...panel.querySelectorAll<HTMLButtonElement>(
        ':is([role="menuitemradio"], [role="menuitem"]):not(:disabled)',
      ),
    ];
    const position = () => {
      const anchor = button.getBoundingClientRect();
      const above = anchor.top - 14;
      const below = window.innerHeight - anchor.bottom - 14;
      const up = above > below && (!props.id || below < 360);
      const width = Math.min(
        window.innerWidth - 16,
        props.id ? anchor.width : props.kind === "model" ? 390 : 282,
      );
      panel.style.width = `${width}px`;
      panel.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`;
      panel.style.maxHeight = `${Math.max(96, up ? above : below)}px`;
      panel.style.top = up ? "auto" : `${anchor.bottom + 6}px`;
      panel.style.bottom = up ? `${window.innerHeight - anchor.top + 6}px` : "auto";
    };
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !panel.contains(target) && !button.contains(target))
        close(false);
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(button)) position();
    };
    onSettled(() => {
      position();
      if (role() === "menu") {
        const list = items();
        (list.find((item) => item.getAttribute("aria-checked") === "true") ?? list[0])?.focus();
      }
      document.addEventListener("pointerdown", outside);
      document.addEventListener("focusin", outside);
      document.addEventListener("scroll", scroll, true);
      window.addEventListener("resize", position);
      return () => {
        document.removeEventListener("pointerdown", outside);
        document.removeEventListener("focusin", outside);
        document.removeEventListener("scroll", scroll, true);
        window.removeEventListener("resize", position);
      };
    });
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (
        event.key === "Tab" &&
        (role() === "menu" || (event.shiftKey && event.target instanceof HTMLInputElement))
      ) {
        close(false);
      } else if (role() === "menu") {
        const list = items();
        const i = list.indexOf(document.activeElement as HTMLButtonElement);
        const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 }[event.key];
        if (next !== undefined) {
          event.preventDefault();
          list[(next + list.length) % list.length]?.focus();
        }
      }
    };
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useAriaPropsSupportedByRole: the dynamic role is always either a labelled dialog or a labelled menu.
      <div
        ref={panel}
        role={role()}
        id={panelId}
        class="model-menu"
        aria-label={props.label}
        data-model-list={props.kind === "model" ? "" : undefined}
        onKeyDown={keydown}
      >
        {props.content(close, keyboard)}
      </div>
    );
  };
  return (
    <div class={props.id ? "field-popup" : "toolbar-popup"} data-popup={props.kind}>
      <button
        type="button"
        ref={button}
        class={
          props.id
            ? "inp field-trigger"
            : props.kind === "record"
              ? "group relative icon-btn size-8 rounded-full aria-expanded:bg-hover"
              : props.kind === "quick"
                ? "quick-action min-w-0 shrink"
                : "model-trigger"
        }
        data-model-menu={!props.id && props.kind === "model" ? "" : undefined}
        data-record={props.kind === "record" ? "" : undefined}
        data-mode-menu={props.kind === "mode" ? "" : undefined}
        id={props.id}
        aria-label={props.buttonLabel}
        title={props.title}
        disabled={props.disabled}
        aria-haspopup={role()}
        aria-controls={open() ? panelId : undefined}
        aria-expanded={open() ? "true" : "false"}
        onClick={(event) => (open() ? close() : show(event.detail === 0))}
        onKeyDown={(event) => {
          if (!open() && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            show(true);
          }
        }}
      >
        {props.trigger}
        <Show when={props.kind !== "record"}>
          <Icon name="down" size={14} />
        </Show>
      </button>
      <Show when={open()}>
        <Surface />
      </Show>
    </div>
  );
};
