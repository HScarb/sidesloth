import {
  displayName,
  findModel,
  type ModelRef,
  type ModelStatus,
  type ProviderSettings,
  protocolOf,
  testEndpoint,
  toolSupport,
} from "@sidesloth/llm/settings";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
  Show,
  useContext,
} from "solid-js";
import { withModelFacts, withProviderFacts } from "../platform/model-facts";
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
import { normalize } from "./rules";
import { SaveBar } from "./SaveBar";
import { plain, stable } from "./state";
import { TranslationOptions } from "./TranslationOptions";

/** A draft choice never reaches the panel until the reader saves a fresh successful test. */
const ConnectBar: Component<{
  token: string;
  saving: boolean;
  onSaving: (saving: boolean) => void;
}> = (props) => {
  const options = useContext(OptionsContext);
  const state = options.state;
  const provider = createMemo(() =>
    state.draft.providers.find((p) => p.id === state.selected && p.enabled),
  );
  const [picked, setPicked] = createSignal<string | undefined>(
    () => provider()?.models.find((m) => m.enabled)?.id,
  );
  const model = () =>
    provider()?.models.find((m) => m.enabled && m.id === picked()) ??
    provider()?.models.find((m) => m.enabled);
  const ref = () => ({ provider: provider()?.id ?? "", model: model()?.id ?? "" });
  const endpoint = () => {
    const p = provider();
    const m = model();
    return p && m && testEndpoint(p, protocolOf(p, m));
  };
  const choices = createMemo(() => {
    const p = provider();
    return p ? [withProviderFacts(p)] : [];
  });
  // Include keys, per-model overrides and headers, not just the visible URL. Never persist this key.
  const identity = createMemo(() => {
    const p = provider();
    return (
      p && stable([p.id, options.urlOf(p), p.protocol, p.endpoints, p.keys, p.headers, model()])
    );
  });
  let request: AbortController | undefined;
  createEffect(identity, () => () => request?.abort());
  const [result, setResult] = createSignal<ModelStatus | "testing" | "failed" | null>(() => {
    identity();
    return null;
  });
  const outcome = () => {
    const current = result();
    return typeof current === "object" ? current : null;
  };
  const test = async () => {
    const current = provider();
    if (!current || !endpoint()) return;
    const p = normalize({ version: 2, providers: [plain(current)] }).providers[0];
    const m = p?.models.find((candidate) => candidate.id === model()?.id);
    if (!p || !m) return;
    const run = new AbortController();
    request = run;
    setResult("testing");
    const status = await options.testConnection(p, m, run.signal).catch(() => null);
    if (!run.signal.aborted) setResult(status ?? "failed");
  };
  const back = () => {
    if (location.hash === `#/models/connect/${props.token}`)
      location.replace(`#/models/return/${props.token}`);
  };
  const save = async () => {
    const status = outcome();
    if (!status?.ok || props.saving) return;
    props.onSaving(true);
    const saved = await options.save({ ref: ref(), result: status });
    if (options.isClosed()) return;
    props.onSaving(false);
    if (saved) back();
  };
  const failed = () => result() === "failed" || outcome()?.ok === false;
  const message = () => {
    if (state.saveError) return state.saveError;
    if (!endpoint()) return msg("connect_steps");
    if (failed()) return outcome()?.error || msg("menu_test_failed");
    if (outcome()?.ok) return msg("connect_passed");
    return msg("connect_destination", endpoint() ?? "");
  };
  return (
    <div class="savebar connect" data-connect>
      <p role="status" class={{ err: failed() || !!state.saveError }}>
        {message()} <Show when={state.external}>{msg("options_external")}</Show>
      </p>
      <Show when={model()}>
        <ModelPicker
          id="model-choice"
          providers={choices()}
          selected={ref()}
          results={{}}
          onPick={(next) => setPicked(next.model)}
          label={msg("options_choice")}
          trigger={
            <span class="option-name">
              {provider()?.name} / {model()?.id}
            </span>
          }
        />
      </Show>
      <button
        type="button"
        class="btn btn-ghost"
        data-connect-cancel
        disabled={props.saving}
        onClick={back}
      >
        {msg("options_cancel")}
      </button>
      <button
        type="button"
        class="btn btn-secondary"
        data-connect-test
        disabled={!endpoint() || props.saving || result() === "testing"}
        onClick={() => void test()}
      >
        {msg(
          result() === "testing"
            ? "options_testing"
            : failed()
              ? "connect_retry"
              : "options_test_model",
        )}
      </button>
      <button
        type="button"
        class="btn btn-primary"
        data-connect-save
        disabled={!outcome()?.ok || props.saving}
        onClick={() => void save()}
      >
        {msg("connect_save")}
      </button>
    </div>
  );
};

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
  const [saving, setSaving] = createSignal(false);
  return (
    <>
      <header class="page-head">
        <h1>{msg("options_nav_models")}</h1>
        <p class="lead">{msg(options.setup() ? "connect_intro" : "options_models_lead")}</p>
      </header>
      <Show when={options.state.read !== "unreadable"} fallback={<Unreadable />}>
        <Show when={options.state.read === "ok"}>
          <Show when={!options.setup()}>
            <ModelChoice />
          </Show>
          <div class="work" inert={saving()}>
            <ProviderList />
            <ProviderDetail />
          </div>
          <Show when={options.setup()} keyed fallback={<SaveBar />}>
            {(token) => <ConnectBar token={token} saving={saving()} onSaving={setSaving} />}
          </Show>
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
