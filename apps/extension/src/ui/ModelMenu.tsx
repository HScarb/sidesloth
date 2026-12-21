// The model menu beside the mode switch: one global choice, changed at once.
// It opens upward over the input; opened from the keyboard, focus lands on the
// checked model, arrows move, Escape closes back to the button.
import {
  displayName,
  type Effort,
  effortKey,
  findModel,
  type ModelRef,
  reasoningSupport,
  toolSupport,
} from "@sidesloth/llm/settings";
import { type Component, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../chat/chat";
import { Icon } from "./Icon";
import { type MessageKey, msg } from "./i18n";

const EFFORTS: readonly (Effort | null)[] = [null, "low", "medium", "high"];
const effortName = (effort: Effort | null) =>
  msg(effort ? (`effort_${effort}` as MessageKey) : "effort_default");

export type MenuControls = { open(byKeyboard: boolean): void };

export const ModelMenu: Component<{
  chat: Chat;
  onManage: () => void;
  controls?: (controls: MenuControls) => void;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement;
  let menu: HTMLDivElement | undefined;
  let wrapper!: HTMLSpanElement;

  const view = () => {
    const read = props.chat.models();
    if (read.status !== "ok") return { groups: [], current: null };
    const groups = read.settings.providers
      .filter((p) => p.enabled)
      .map((provider) => ({
        provider,
        models: provider.models
          .filter((m) => m.enabled)
          .map((model) => {
            const status = read.results[provider.id]?.models[model.id];
            return {
              model,
              ref: { provider: provider.id, model: model.id },
              qaOnly: toolSupport(model, status) === false,
              failed: status?.ok === false,
              error: status?.error ?? "",
            };
          }),
      }))
      .filter((group) => group.models.length > 0);
    const found = findModel(read.settings, read.choice.selected);
    const current = found && {
      ...found,
      ref: { provider: found.provider.id, model: found.model.id },
      reasons: reasoningSupport(found.model) !== false,
      effort: read.choice.effort[effortKey(found.provider.id, found.model.id)] ?? null,
    };
    return { groups, current };
  };
  const current = () => view().current;
  const shownEffort = () => {
    const now = current();
    return now?.reasons ? now.effort : null;
  };
  const name = () => {
    const now = current();
    return now ? displayName(now.model) : msg("menu_choose");
  };
  const label = () => {
    if (!current()) return msg("menu_choose");
    const effort = shownEffort();
    return effort
      ? msg("menu_trigger_effort", name(), effortName(effort))
      : msg("menu_trigger", name());
  };
  const isCurrent = (ref: ModelRef) =>
    current()?.ref.provider === ref.provider && current()?.ref.model === ref.model;

  const items = () => [...(menu?.querySelectorAll<HTMLElement>("[data-menu-item]") ?? [])];
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.focus();
  };
  const show = (byKeyboard: boolean) => {
    setOpen(true);
    onSettled(() => {
      if (!menu) return;
      // Up to 12px below the panel's top; longer menus scroll inside.
      menu.style.maxHeight = `${Math.max(120, trigger.getBoundingClientRect().top - 18)}px`;
      if (byKeyboard)
        (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus();
    });
  };

  const pick = (ref: ModelRef) => {
    close(true);
    void props.chat.selectModel(ref);
  };
  const setEffort = (effort: Effort | null) => {
    const now = current();
    if (now) void props.chat.setEffort(now.ref, effort);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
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
  const onEffortKey = (event: KeyboardEvent, effort: Effort | null) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = EFFORTS.indexOf(effort) + (event.key === "ArrowRight" ? 1 : -1);
    const next = EFFORTS[Math.max(0, Math.min(EFFORTS.length - 1, index))] ?? null;
    setEffort(next);
    menu?.querySelector<HTMLElement>(`[data-effort="${next ?? "default"}"]`)?.focus();
  };

  onSettled(() => {
    props.controls?.({ open: show });
    const outside = (event: PointerEvent) => {
      if (open() && event.target instanceof Node && !wrapper.contains(event.target)) close(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  });

  return (
    <span class="relative flex min-w-0" ref={wrapper}>
      <button
        type="button"
        ref={trigger}
        data-model-menu
        class={["model-trigger", { "text-muted": !current() }]}
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        aria-label={label()}
        title={current() ? `${current()?.provider.name} / ${current()?.model.id}` : label()}
        onClick={(event) => (open() ? close(false) : show(event.detail === 0))}
        onKeyDown={(event) => {
          if (!open() && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            show(true);
          }
        }}
      >
        <span class="truncate">{name()}</span>
        <Show when={shownEffort()}>
          {(effort) => <span class="effort-tag">{effortName(effort())}</span>}
        </Show>
        <Icon name="down" size={13} />
      </button>
      <Show when={open()}>
        <div
          ref={menu}
          role="menu"
          aria-label={msg("menu_label")}
          data-model-list
          class="model-menu"
          onKeyDown={onKeyDown}
        >
          <Show
            when={view().groups.length > 0}
            fallback={<p class="px-2 py-1.5 text-xs text-muted">{msg("menu_empty")}</p>}
          >
            <For each={view().groups}>
              {(group) => (
                <fieldset aria-label={group.provider.name}>
                  <div class="menu-label" aria-hidden="true">
                    {group.provider.name}
                  </div>
                  <For each={group.models}>
                    {(row) => (
                      <button
                        type="button"
                        role="menuitemradio"
                        data-menu-item
                        data-model={row.model.id}
                        class="menu-item"
                        aria-checked={isCurrent(row.ref) ? "true" : "false"}
                        title={row.model.id}
                        onClick={() => pick(row.ref)}
                      >
                        <span class="menu-check">
                          <Icon name="check" size={14} />
                        </span>
                        <span class="min-w-0 flex-1 truncate">{displayName(row.model)}</span>
                        <Show when={row.qaOnly}>
                          <span class="menu-why" title={msg("menu_qa_only_hint")}>
                            <Icon name="lock" size={12} />
                            {msg("menu_qa_only")}
                          </span>
                        </Show>
                        <Show when={row.failed}>
                          <span class="menu-why text-warn" title={row.error}>
                            {msg("menu_test_failed")}
                          </span>
                        </Show>
                      </button>
                    )}
                  </For>
                </fieldset>
              )}
            </For>
          </Show>
          <Show when={current()?.reasons}>
            <div class="menu-sep" />
            <div class="grid gap-1 px-2 py-1.5">
              <div id="effort-label" class="text-xs text-muted">
                {msg("menu_effort")}
              </div>
              <div role="radiogroup" aria-labelledby="effort-label" class="effort-seg">
                <For each={EFFORTS}>
                  {(effort) => (
                    // biome-ignore lint/a11y/useSemanticElements: a segmented control of buttons with a roving tab stop, as in the prototype.
                    <button
                      type="button"
                      role="radio"
                      data-effort={effort ?? "default"}
                      aria-checked={shownEffort() === effort ? "true" : "false"}
                      tabindex={shownEffort() === effort ? 0 : -1}
                      title={effort ? `reasoning effort: ${effort}` : msg("effort_default_hint")}
                      onClick={() => setEffort(effort)}
                      onKeyDown={(event) => onEffortKey(event, effort)}
                    >
                      {effortName(effort)}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <div class="menu-sep" />
          <button
            type="button"
            role="menuitem"
            data-menu-item
            data-manage-models
            class="menu-item"
            onClick={() => {
              close(false);
              props.onManage();
            }}
          >
            <span class="menu-check visible text-muted">
              <Icon name="settings" size={14} />
            </span>
            <span class="flex-1">{msg("menu_manage")}</span>
          </button>
        </div>
      </Show>
    </span>
  );
};
