import {
  displayName,
  findModel,
  type ModelRef,
  type ProviderSettings,
  toolSupport,
} from "@sidesloth/llm/settings";
import { type Component, createMemo, createSignal, onSettled, Show, useContext } from "solid-js";
import { withModelFacts } from "../platform/model-facts";
import {
  loadTranslationSettings,
  type TranslationSettings,
  updateTranslationSettings,
  watchTranslationSettings,
} from "../platform/translation-settings";
import { msg } from "../ui/i18n";
import { ModelPicker } from "../ui/ModelPicker";
import { OptionsContext } from "./controller";
import { ParamsDrawer } from "./ParamsDrawer";
import { ProviderDetail } from "./ProviderDetail";
import { ProviderList } from "./ProviderList";
import { SaveBar } from "./SaveBar";
import { TranslationOptions } from "./TranslationOptions";

/** Both pickers list saved providers only, never the draft being edited below. */
const ModelField: Component<{
  saved: ProviderSettings;
  selected: ModelRef | null;
  onPick: (ref: ModelRef) => void;
  onFollow?: () => void;
}> = (props) => {
  const options = useContext(OptionsContext);
  const id = () => (props.onFollow ? "translation-model" : "model-choice");
  const following = () => !!props.onFollow && !props.selected;
  const found = createMemo(() =>
    findModel(props.saved, following() ? options.state.choice.selected : props.selected),
  );
  const unavailable = () => !!props.onFollow && !!props.selected && !found();
  const noTools = createMemo(() => {
    const f = found();
    return (
      !props.onFollow &&
      !!f &&
      toolSupport(f.model, options.state.status[f.provider.id]?.models[f.model.id], f.provider) ===
        false
    );
  });
  const name = () => {
    if (following()) return msg("options_translation_follow");
    const selected = found();
    return selected
      ? displayName(selected.model)
      : msg(unavailable() ? "options_translation_unavailable" : "options_choice_none");
  };
  const channel = () =>
    `${found()?.provider.name || msg("options_unnamed_provider")} / ${found()?.model.id}`;
  const hint = () =>
    props.onFollow
      ? msg(unavailable() ? "options_translation_reselect" : "options_translation_hint")
      : msg(noTools() ? "options_choice_no_tools" : "options_choice_hint");

  return (
    <div class="def">
      <label for={id()}>
        {msg(props.onFollow ? "options_translation_model" : "options_choice")}
      </label>
      <ModelPicker
        id={id()}
        providers={props.saved.providers}
        selected={props.selected}
        results={options.state.status}
        onPick={props.onPick}
        follow={
          props.onFollow
            ? { label: msg("options_translation_follow"), onPick: props.onFollow }
            : undefined
        }
        title={found() ? channel() : undefined}
        trigger={
          <span class="option-body">
            <span class="option-name">{name()}</span>
            <Show when={found()}>
              <span class="option-id">{channel()}</span>
            </Show>
          </span>
        }
      />
      <p class={["say", { warn: noTools() || unavailable() }]}>{hint()}</p>
    </div>
  );
};

const ModelChoice: Component = () => {
  const options = useContext(OptionsContext);
  const saved = createMemo(() => withModelFacts(options.state.saved));
  const [translation, setTranslation] = createSignal<TranslationSettings | null>();
  onSettled(() => {
    let pending = true;
    const stop = watchTranslationSettings((next) => {
      pending = false;
      setTranslation(next);
    });
    void loadTranslationSettings().then((settings) => {
      if (pending) setTranslation(settings);
    });
    return () => {
      pending = false;
      stop();
    };
  });
  const update = async (change: Partial<TranslationSettings>) => {
    if (!(await updateTranslationSettings(change)) && !options.isClosed())
      options.toast(msg("options_save_failed"));
  };
  const fixed = () => {
    const model = translation()?.model;
    return model && model !== "follow" ? model : null;
  };

  return (
    <section class="defaults" aria-label={msg("options_nav_models")}>
      <ModelField
        saved={saved()}
        selected={options.state.choice.selected}
        onPick={(ref) => void options.choose(ref)}
      />
      <Show when={translation() === null}>
        <p class="notice bad" role="alert">
          {msg("options_translation_unreadable")}
        </p>
      </Show>
      <Show when={translation()}>
        {(settings) => (
          <>
            <ModelField
              saved={saved()}
              selected={fixed()}
              onPick={(model) => void update({ model })}
              onFollow={() => void update({ model: "follow" })}
            />
            <TranslationOptions settings={settings()} onUpdate={update} />
          </>
        )}
      </Show>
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
