import type { ModelRef, Provider, ProviderStatus } from "@sidesloth/llm/settings";
import type { JSX } from "@solidjs/web";
import { type Component, createMemo, createSignal, onSettled, Show } from "solid-js";
import { Icon } from "./Icon";
import { msg } from "./i18n";
import { ModelFacts } from "./ModelFacts";
import { ModelWindow, type WindowControls } from "./ModelWindow";
import { formatMs } from "./model-format";
import { type ModelEntry, matchModels, modelEntries } from "./model-list";
import { type MenuControls, Popup } from "./Popup";

type PickerProps = {
  providers: readonly Provider[];
  results: ProviderStatus;
  selected: ModelRef | null;
  onPick: (ref: ModelRef) => void;
  onManage?: () => void;
  follow?: { label: string; onPick: () => void };
  effort?: JSX.Element;
};

const Picker: Component<{ source: PickerProps; close: () => void; keyboard: boolean }> = (
  props,
) => {
  let search!: HTMLInputElement;
  let list: WindowControls | undefined;
  let footer: HTMLButtonElement | undefined;
  const following = createMemo(() => !!props.source.follow && !props.source.selected);
  const [query, setQuery] = createSignal("");
  const entries = createMemo(() => modelEntries(props.source.providers, true));
  const shown = createMemo(() => matchModels(entries(), query()));
  const active = (entry: ModelEntry) =>
    entry.provider.id === props.source.selected?.provider &&
    entry.model.id === props.source.selected.model;
  const pick = (row: ModelEntry) => {
    props.close();
    props.source.onPick({ provider: row.provider.id, model: row.model.id });
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || !(event.target instanceof HTMLElement)) return;
    const count = shown().length;
    const fromSearch = event.target === search;
    const fromFooter = event.target === footer;
    if (!fromSearch && !fromFooter && !event.target.hasAttribute("data-index")) return;
    if (fromSearch && event.key === "Enter") {
      event.preventDefault();
      const first = shown()[0];
      if (first) pick(first);
      return;
    }
    const at = fromFooter ? count : Number(event.target.dataset.index);
    let next: number;
    if (event.key === "ArrowDown") next = fromSearch || fromFooter ? 0 : at + 1;
    else if (event.key === "ArrowUp") next = fromSearch ? count - 1 : at - 1;
    else if (!fromSearch && event.key === "Home") next = 0;
    else if (!fromSearch && event.key === "End") next = count - 1;
    else return;
    event.preventDefault();
    if (footer && (next === count || next < 0)) footer.focus();
    else if (count) list?.reveal((next + count) % count, true);
  };
  onSettled(() => {
    if (props.keyboard && following()) footer?.focus({ preventScroll: true });
    else if (!props.keyboard || !shown().length) search.focus({ preventScroll: true });
  });
  return (
    <div class="picker">
      <div class="picker-search">
        <Icon name="search" />
        <input
          type="search"
          ref={search}
          onKeyDown={keydown}
          aria-label={msg("model_search")}
          placeholder={msg("model_search")}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
      </div>
      <Show
        when={shown().length > 0}
        fallback={
          <p class="picker-empty" role="status">
            {query().trim() ? msg("options_no_match", query().trim()) : msg("menu_empty")}
          </p>
        }
      >
        <ModelWindow
          entries={shown()}
          filter={query()}
          picker
          controls={(controls) => {
            list = controls;
            if (!query() && !following())
              controls.reveal(Math.max(0, shown().findIndex(active)), props.keyboard);
          }}
          render={(row, index) => {
            const status = () => props.source.results[row.provider.id]?.models[row.model.id];
            const id = `${row.channel} / ${row.model.id}`;
            const result = () =>
              !status()
                ? msg("options_untested")
                : status()?.ok
                  ? formatMs(status()?.ms) || msg("model_passed")
                  : msg("menu_test_failed");
            return (
              <button
                type="button"
                role="option"
                class="menu-item model-option"
                data-model={row.model.id}
                data-index={index}
                aria-selected={active(row) ? "true" : "false"}
                aria-posinset={index + 1}
                aria-setsize={shown().length}
                tabindex={active(row) || (index === 0 && !props.source.selected) ? 0 : -1}
                title={`${row.name}\n${id}`}
                onKeyDown={keydown}
                onClick={() => pick(row)}
              >
                <span class="sr-only">{row.maker || msg("model_other")}</span>
                <span class="menu-check">
                  <Icon name="check" size={15} />
                </span>
                <span class="option-body">
                  <span class="option-name">{row.name}</span>
                  <span class="option-id">{id}</span>
                  <span class="option-info">
                    <ModelFacts
                      model={row.model}
                      provider={row.provider}
                      status={status()}
                      picker
                    />
                    <span
                      class={[
                        "option-result",
                        { passed: status()?.ok, failed: status()?.ok === false },
                      ]}
                      title={status()?.error || result()}
                    >
                      {result()}
                    </span>
                  </span>
                </span>
              </button>
            );
          }}
        />
      </Show>
      {props.source.effort}
      <Show when={props.source.follow || props.source.onManage}>
        <div class="picker-footer">
          <button
            type="button"
            ref={footer}
            onKeyDown={keydown}
            data-manage-models={props.source.onManage ? "" : undefined}
            aria-pressed={props.source.follow ? (following() ? "true" : "false") : undefined}
            class="menu-item"
            onClick={() => {
              props.close();
              (props.source.follow?.onPick ?? props.source.onManage)?.();
            }}
          >
            <Show when={props.source.follow} fallback={<Icon name="settings" size={15} />}>
              <span class="grid size-4 place-items-center">
                <Show when={following()}>
                  <Icon name="check" size={15} />
                </Show>
              </span>
            </Show>
            {props.source.follow?.label ?? msg("menu_manage")}
          </button>
        </div>
      </Show>
    </div>
  );
};

export const ModelPicker: Component<
  PickerProps & {
    id?: string;
    trigger: JSX.Element;
    label?: string;
    title?: string;
    controls?: (controls: MenuControls) => void;
  }
> = (props) => (
  <Popup
    kind="model"
    id={props.id}
    label={msg("menu_label")}
    buttonLabel={props.label}
    title={props.title}
    trigger={props.trigger}
    controls={props.controls}
    content={(close, keyboard) => <Picker source={props} close={close} keyboard={keyboard} />}
  />
);
