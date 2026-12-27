import {
  displayName,
  type Effort,
  effectiveEffort,
  effortOptions,
  findModel,
} from "@sidesloth/llm/settings";
import { type Component, createMemo, For, Show } from "solid-js";
import type { Chat } from "../chat/chat";
import { msg } from "./i18n";
import { ModelPicker } from "./ModelPicker";
import type { MenuControls } from "./Popup";

export type { MenuControls } from "./Popup";

const effortName = (effort: Effort | null) => msg(effort ? `effort_${effort}` : "effort_default");

const EffortButtons: Component<{
  levels: readonly Effort[];
  selected: Effort | null;
  choose: (level: Effort | null) => void;
}> = (props) => {
  const levels = createMemo(() => [null, ...props.levels]);
  const move = (event: KeyboardEvent, level: Effort | null) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = levels().indexOf(level) + (event.key === "ArrowRight" ? 1 : -1);
    const next = levels()[index];
    if (next === undefined) return;
    props.choose(next);
    (event.currentTarget as HTMLElement).parentElement
      ?.querySelector<HTMLElement>(`[data-effort="${next ?? "default"}"]`)
      ?.focus();
  };
  return (
    <Show when={props.levels.length}>
      <div class="effort-controls">
        <div id="effort-label" class="text-xs text-muted">
          {msg("menu_effort")}
        </div>
        <div role="radiogroup" aria-labelledby="effort-label" class="effort-seg">
          <For each={levels()}>
            {(effort) => (
              // biome-ignore lint/a11y/useSemanticElements: a segmented control with a roving tab stop
              <button
                type="button"
                role="radio"
                data-effort={effort ?? "default"}
                aria-checked={props.selected === effort ? "true" : "false"}
                tabindex={props.selected === effort ? 0 : -1}
                title={effort ? effortName(effort) : msg("effort_default_hint")}
                onClick={() => props.choose(effort)}
                onKeyDown={(event) => move(event, effort)}
              >
                {effortName(effort)}
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
};

export const ModelMenu: Component<{
  chat: Chat;
  onManage: () => void;
  controls?: (controls: MenuControls) => void;
}> = (props) => {
  const read = createMemo(() => {
    const models = props.chat.models();
    return models.status === "ok" ? models : null;
  });
  const current = createMemo(() => {
    const models = read();
    return models && findModel(models.settings, models.choice.selected);
  });
  const effort = createMemo(() => {
    const now = current();
    const choice = read()?.choice;
    return now && choice ? effectiveEffort(now.model, now.provider, choice) : null;
  });
  const name = () => {
    const now = current();
    return now ? displayName(now.model) : msg("menu_choose");
  };
  const label = () => {
    if (!current()) return msg("menu_choose");
    return effort()
      ? msg("menu_trigger_effort", name(), effortName(effort()))
      : msg("menu_trigger", name());
  };
  return (
    <ModelPicker
      controls={props.controls}
      label={label()}
      title={
        current() ? `${name()}\n${current()?.provider.name} / ${current()?.model.id}` : label()
      }
      providers={read()?.settings.providers ?? []}
      results={read()?.results ?? {}}
      selected={read()?.choice.selected ?? null}
      onPick={(ref) => void props.chat.selectModel(ref)}
      onManage={props.onManage}
      trigger={
        <>
          <span
            class={[
              "min-w-0 text-start text-balance leading-tight wrap-anywhere line-clamp-2",
              { "text-muted": !current() },
            ]}
          >
            {name()}
          </span>
          <Show when={effort()}>
            {(level) => <span class="effort-tag">{effortName(level())}</span>}
          </Show>
        </>
      }
      effort={
        <Show when={current()}>
          {(now) => (
            <EffortButtons
              levels={effortOptions(now().model, now().provider)}
              selected={effort()}
              choose={(level) =>
                void props.chat.setEffort(
                  { provider: now().provider.id, model: now().model.id },
                  level,
                )
              }
            />
          )}
        </Show>
      }
    />
  );
};
