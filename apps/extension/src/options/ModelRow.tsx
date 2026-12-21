import {
  contextWindowOf,
  type Model,
  type Provider,
  reasoningSupport,
  toolSupport,
} from "@sidesloth/llm";
import { type Component, Match, Show, Switch, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { formatMs, formatTokens, protocolName } from "./format";

export const ModelRow: Component<{ provider: Provider; model: Model; fresh: boolean }> = (
  props,
) => {
  const options = useContext(OptionsContext);
  const pid = () => props.provider.id;
  const result = () => options.state.status[pid()]?.models[props.model.id];
  const running = () => !!options.state.running[pid()]?.[`m:${props.model.id}`];
  const tools = () => toolSupport(props.model, result());
  const gone = () => props.model.source === "list" && !props.model.listed;
  const name = () => props.model.prefs.displayName.trim();
  const protocol = () => {
    const chosen = props.model.prefs.protocol;
    return chosen === "auto" ? null : chosen;
  };

  return (
    <div
      class={["mrow", { unpicked: !props.model.enabled, gone: gone() }]}
      data-model={props.model.id}
    >
      <input
        type="checkbox"
        checked={props.model.enabled}
        aria-label={msg("options_enable_named", props.model.id)}
        onChange={(e) => {
          const on = e.currentTarget.checked;
          options.editModel(pid(), props.model.id, (m) => {
            m.enabled = on;
          });
        }}
      />
      <div class="mid">
        <span class="id mono" title={props.model.id}>
          {props.model.id}
        </span>
        <div class="tags">
          <Show when={props.fresh}>
            <span class="tag new">{msg("options_tag_new")}</span>
          </Show>
          <Show when={gone()}>
            <span class="tag gone">{msg("options_tag_gone")}</span>
          </Show>
          <Show when={props.model.source === "manual"}>
            <span class="tag">{msg("options_tag_manual")}</span>
          </Show>
          <Show when={name()}>
            <span class="tag set" title={msg("options_display_name")}>
              {name()}
            </span>
          </Show>
          <Show when={contextWindowOf(props.model)}>
            <span class="tag" title={msg("options_context_window")}>
              {formatTokens(contextWindowOf(props.model))}
            </span>
          </Show>
          <Show when={tools() !== undefined}>
            <span
              class={["tag", { no: tools() === false }]}
              title={msg(tools() ? "options_tools_yes" : "options_tools_no")}
            >
              {msg("options_tag_tools")}
            </span>
          </Show>
          <Show when={reasoningSupport(props.model)}>
            <span class="tag">{msg("options_tag_reasoning")}</span>
          </Show>
          <Show when={protocol()}>
            {(p) => <span class="tag set">{msg(protocolName[p()])}</span>}
          </Show>
        </div>
      </div>
      <Switch
        fallback={
          <div class="mres">
            <span>{props.model.enabled ? msg("options_untested") : ""}</span>
          </div>
        }
      >
        <Match when={running()}>
          <div class="mres">
            <span class="dot run" />
            <span>{msg("options_testing")}</span>
          </div>
        </Match>
        <Match when={result()?.ok}>
          <div class="mres ok">
            <span class="dot ok" />
            <span>{formatMs(result()?.ms)}</span>
          </div>
        </Match>
        <Match when={result()}>
          <div class="mres bad">
            <span class="dot bad" />
            <span title={result()?.error}>{result()?.error}</span>
          </div>
        </Match>
      </Switch>
      <div class="macts">
        <button
          type="button"
          class="icon-btn icon-btn--sm"
          title={msg("options_test_model")}
          aria-label={msg("options_test_named", props.model.id)}
          disabled={running()}
          onClick={() => void options.testModels(pid(), [props.model.id])}
        >
          <Icon name="play" size={13} />
        </button>
        <button
          type="button"
          class="icon-btn icon-btn--sm"
          title={msg("options_params")}
          aria-label={msg("options_params_named", props.model.id)}
          onClick={() => {
            const drawer = { provider: pid(), model: props.model.id };
            options.setState((s) => {
              s.drawer = drawer;
            });
          }}
        >
          <Icon name="sliders" size={16} />
        </button>
      </div>
    </div>
  );
};
