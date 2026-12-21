import { type Component, createSignal, Show, useContext } from "solid-js";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";

/** Shown while the provider list has unsaved changes. */
export const SaveBar: Component = () => {
  const options = useContext(OptionsContext);
  const [saving, setSaving] = createSignal(false);
  /** A new provider needs a name and at least one endpoint before it can be saved. */
  const incomplete = () => {
    const saved = new Set(options.state.saved.providers.map((p) => p.id));
    return options.state.draft.providers.some(
      (p) =>
        !saved.has(p.id) && (!p.name.trim() || !Object.values(p.endpoints).some((url) => !!url)),
    );
  };
  const text = () => {
    if (options.state.saveError) return options.state.saveError;
    if (incomplete()) return msg("options_save_needs");
    if (options.state.external) return msg("options_external");
    return msg("options_unsaved_changes");
  };
  const save = async () => {
    setSaving(true);
    await options.save();
    if (!options.isClosed()) setSaving(false);
  };
  return (
    <Show when={options.dirty() || options.state.saveError}>
      <div class="savebar" data-savebar>
        <p class={{ err: !!options.state.saveError, warn: options.state.external }}>{text()}</p>
        <button type="button" class="btn btn-ghost" onClick={() => options.discard()}>
          {msg("options_discard")}
        </button>
        <button
          type="button"
          class="btn btn-primary"
          data-save
          disabled={incomplete() || saving()}
          onClick={() => void save()}
        >
          {msg("options_save")}
        </button>
      </div>
    </Show>
  );
};
