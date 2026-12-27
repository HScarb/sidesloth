import { displayName, findModel, toolSupport } from "@sidesloth/llm/settings";
import { type Component, createMemo, Show, useContext } from "solid-js";
import { withModelFacts } from "../platform/model-facts";
import { msg } from "../ui/i18n";
import { ModelPicker } from "../ui/ModelPicker";
import { OptionsContext } from "./controller";
import { ParamsDrawer } from "./ParamsDrawer";
import { ProviderDetail } from "./ProviderDetail";
import { ProviderList } from "./ProviderList";
import { SaveBar } from "./SaveBar";

/** "Model in use": saved providers only, since that is what the background answers with. */
const ModelChoice: Component = () => {
  const options = useContext(OptionsContext);
  const saved = createMemo(() => withModelFacts(options.state.saved));
  const found = createMemo(() => findModel(saved(), options.state.choice.selected));
  const noTools = createMemo(() => {
    const f = found();
    return (
      !!f &&
      toolSupport(f.model, options.state.status[f.provider.id]?.models[f.model.id], f.provider) ===
        false
    );
  });
  const channel = () =>
    `${found()?.provider.name || msg("options_unnamed_provider")} / ${found()?.model.id}`;

  return (
    <section class="defaults" aria-label={msg("options_choice")}>
      <div class="def">
        <label for="model-choice">{msg("options_choice")}</label>
        <ModelPicker
          id="model-choice"
          providers={saved().providers}
          selected={options.state.choice.selected}
          results={options.state.status}
          onPick={(ref) => void options.choose(ref)}
          title={found() ? channel() : undefined}
          trigger={
            <Show when={found()} fallback={<span>{msg("options_choice_none")}</span>}>
              {(now) => (
                <span class="option-body">
                  <span class="option-name">{displayName(now().model)}</span>
                  <span class="option-id">{channel()}</span>
                </span>
              )}
            </Show>
          }
        />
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
