import { displayName, type Model, type Provider } from "@sidesloth/llm/settings";
import { type Component, Match, Show, Switch, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { ModelFacts } from "../ui/ModelFacts";
import { OptionsContext } from "./controller";
import { formatMs, protocolName } from "./format";

export const ModelRow: Component<{ provider: Provider; model: Model; fresh: boolean }> = (
  props,
) => {
  const options = useContext(OptionsContext);
  const pid = () => props.provider.id;
  const result = () =>
    options.setup() ? undefined : options.state.status[pid()]?.models[props.model.id];
  const running = () => !!options.state.running[pid()]?.[`m:${props.model.id}`];
  const gone = () => props.model.source === "list" && !props.model.listed;
  const name = () => displayName(props.model);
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
        <span class="id option-name" title={name()}>
          {name()}
        </span>
        <Show when={name() !== props.model.id}>
          <span class="option-id" title={props.model.id}>
            {props.model.id}
          </span>
        </Show>
        <div class="tags">
          <ModelFacts model={props.model} provider={props.provider} status={result()} />
          <Show when={props.fresh}>
            <span class="tag new">{msg("options_tag_new")}</span>
          </Show>
          <Show when={gone()}>
            <span class="tag gone">{msg("options_tag_gone")}</span>
          </Show>
          <Show when={props.model.source === "manual"}>
            <span class="tag">{msg("options_tag_manual")}</span>
          </Show>
          <Show when={protocol()}>
            {(p) => <span class="tag set">{msg(protocolName[p()])}</span>}
          </Show>
        </div>
      </div>
      <Switch
        fallback={
          <div class="mres">
            <span>{props.model.enabled && !options.setup() ? msg("options_untested") : ""}</span>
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
            <span title={msg("model_passed")}>{formatMs(result()?.ms) || msg("model_passed")}</span>
          </div>
        </Match>
        <Match when={result()}>
          <div class="mres bad">
            <span class="dot bad" />
            <span title={result()?.error}>{result()?.error || msg("menu_test_failed")}</span>
          </div>
        </Match>
      </Switch>
      <div class="macts">
        <Show when={!options.setup()}>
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
        </Show>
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
