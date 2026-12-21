import {
  displayName,
  effortKey,
  findModel,
  type Provider,
  parseEffortKey,
  toolSupport,
} from "@sidesloth/llm";
import { type Component, For, Show, useContext } from "solid-js";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { ParamsDrawer } from "./ParamsDrawer";
import { ProviderDetail } from "./ProviderDetail";
import { ProviderList } from "./ProviderList";
import { SaveBar } from "./SaveBar";

/** "Model in use": saved providers only, since that is what the background answers with. */
const ModelChoice: Component = () => {
  const options = useContext(OptionsContext);
  const groups = () =>
    options.state.saved.providers
      .filter((p) => p.enabled)
      .map((p) => ({ provider: p, models: p.models.filter((m) => m.enabled) }))
      .filter((g) => g.models.length > 0);
  const found = () => findModel(options.state.saved, options.state.choice.selected);
  const value = () => {
    const f = found();
    return f ? effortKey(f.provider.id, f.model.id) : "";
  };
  const noTools = () => {
    const f = found();
    if (!f) return false;
    return toolSupport(f.model, options.state.status[f.provider.id]?.models[f.model.id]) === false;
  };
  const label = (p: Provider, name: string) => `${p.name} / ${name}`;

  return (
    <section class="defaults" aria-label={msg("options_choice")}>
      <div class="def">
        <label for="model-choice">{msg("options_choice")}</label>
        <select
          class="inp"
          id="model-choice"
          onChange={(e) => void options.choose(parseEffortKey(e.currentTarget.value))}
        >
          <Show when={!value()}>
            <option value="" selected>
              {msg("options_choice_none")}
            </option>
          </Show>
          <For each={groups()}>
            {(group) => (
              <optgroup label={group.provider.name}>
                <For each={group.models}>
                  {(model) => (
                    <option
                      value={effortKey(group.provider.id, model.id)}
                      selected={value() === effortKey(group.provider.id, model.id)}
                    >
                      {label(group.provider, displayName(model))}
                    </option>
                  )}
                </For>
              </optgroup>
            )}
          </For>
        </select>
        <p class={["say", { warn: noTools() }]}>
          {msg(noTools() ? "options_choice_no_tools" : "options_choice_hint")}
        </p>
      </div>
    </section>
  );
};

export const ModelsPage: Component = () => {
  const options = useContext(OptionsContext);
  return (
    <>
      <header class="page-head">
        <h1>{msg("options_nav_models")}</h1>
        <p class="lead">{msg("options_models_lead")}</p>
      </header>
      <Show when={options.state.read !== "unreadable"} fallback={<Unreadable />}>
        <Show when={options.state.read === "ok"}>
          <ModelChoice />
          <div class="work">
            <ProviderList />
            <ProviderDetail />
          </div>
          <SaveBar />
          <ParamsDrawer />
        </Show>
      </Show>
    </>
  );
};

const Unreadable: Component = () => (
  <div class="notice bad page-notice" role="alert" data-unreadable>
    <p>{msg("options_unreadable")}</p>
  </div>
);
