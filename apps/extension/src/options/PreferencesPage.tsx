import { type Component, createSignal, For, onSettled, Show, useContext } from "solid-js";
import {
  ANSWER_LANGUAGES,
  loadPreferences,
  MAX_SYSTEM_PROMPT,
  type Preferences,
  TEXT_SIZES,
  THEMES,
  UI_LANGUAGES,
  updatePreferences,
  watchPreferences,
} from "../platform/preferences";
import { Icon } from "../ui/Icon";
import { type MessageKey, msg } from "../ui/i18n";
import { Popup } from "../ui/Popup";
import { OptionsContext } from "./controller";

const TYPING_MS = 400;
type AnswerLanguage = Preferences["answerLanguage"];
const answerValues: AnswerLanguage[] = [
  "question",
  "interface",
  ...(Object.keys(ANSWER_LANGUAGES) as (keyof typeof ANSWER_LANGUAGES)[]),
];
const answerLabel = (value: AnswerLanguage) =>
  value === "question"
    ? msg("prefs_answer_question")
    : value === "interface"
      ? msg("prefs_answer_interface")
      : ANSWER_LANGUAGES[value];
const themeLabel: Record<Preferences["theme"], MessageKey> = {
  system: "prefs_theme_system",
  light: "prefs_theme_light",
  dark: "prefs_theme_dark",
};
const sizeLabel: Record<Preferences["textSize"], MessageKey> = {
  standard: "prefs_size_standard",
  large: "prefs_size_large",
  larger: "prefs_size_larger",
};
const languageLabel = (value: Preferences["uiLanguage"]) =>
  value === "browser" ? msg("prefs_language_browser") : ANSWER_LANGUAGES[value];

/** A row of buttons for a few options; nothing is pressed until the value is read. */
function Choice<T extends string>(props: {
  name: string;
  label: MessageKey;
  options: readonly T[];
  value: T | undefined;
  text: (option: T) => string;
  onPick: (option: T) => void;
}) {
  return (
    <fieldset class="pref" data-pref={props.name}>
      <legend>{msg(props.label)}</legend>
      <div class="seg">
        <For each={props.options}>
          {(option) => (
            <button
              type="button"
              value={option}
              aria-pressed={props.value === option ? "true" : "false"}
              disabled={!props.value}
              onClick={() => props.onPick(option)}
            >
              {props.text(option)}
            </button>
          )}
        </For>
      </div>
    </fieldset>
  );
}

/** Saves shortly after the last key, and at once when the field or the page is left. */
const SystemPrompt: Component<{ saved: string; onSave: (text: string) => void }> = (props) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let save: (() => void) | undefined;
  const saveNow = () => {
    clearTimeout(timer);
    save?.();
    save = undefined;
  };
  onSettled(() => {
    window.addEventListener("pagehide", saveNow);
    return () => {
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  });
  return (
    <textarea
      class="inp"
      id="system-prompt"
      rows="6"
      maxlength={MAX_SYSTEM_PROMPT}
      aria-describedby="system-prompt-hint"
      placeholder={msg("prefs_prompt_placeholder")}
      value={props.saved}
      onInput={(event) => {
        const text = event.currentTarget.value;
        const { onSave } = props;
        save = () => onSave(text);
        clearTimeout(timer);
        timer = setTimeout(saveNow, TYPING_MS);
      }}
      onBlur={saveNow}
    />
  );
};

/** "Preferences": every change is saved and applied at once. */
export const PreferencesPage: Component = () => {
  const options = useContext(OptionsContext);
  const [preferences, setPreferences] = createSignal<Preferences | null>(null);
  // Read once: an echo of an earlier save must not replace text being typed.
  const [prompt, setPrompt] = createSignal<string | null>(null);
  const failed = () => options.toast(msg("prefs_failed"));
  onSettled(() => {
    const stop = watchPreferences(setPreferences);
    loadPreferences().then((read) => {
      setPreferences(read);
      setPrompt(read.systemPrompt);
    }, failed);
    return stop;
  });
  const update = (change: Partial<Preferences>) => void updatePreferences(change).catch(failed);

  return (
    <>
      <header class="page-head">
        <h1>{msg("options_nav_preferences")}</h1>
        <p class="lead">{msg("prefs_lead")}</p>
      </header>
      <div class="work data-box">
        <div class="sec">
          <div class="sec-head">
            <h3>{msg("prefs_interface")}</h3>
          </div>
          <Choice
            name="theme"
            label="prefs_theme"
            options={THEMES}
            value={preferences()?.theme}
            text={(option) => msg(themeLabel[option])}
            onPick={(theme) => update({ theme })}
          />
          <Choice
            name="textSize"
            label="prefs_size"
            options={TEXT_SIZES}
            value={preferences()?.textSize}
            text={(option) => msg(sizeLabel[option])}
            onPick={(textSize) => update({ textSize })}
          />
          <Choice
            name="uiLanguage"
            label="prefs_language"
            options={UI_LANGUAGES}
            value={preferences()?.uiLanguage}
            text={languageLabel}
            onPick={(uiLanguage) => update({ uiLanguage })}
          />
          <p class="hint">{msg("prefs_language_hint")}</p>
        </div>
        <div class="sec">
          <div class="sec-head">
            <h3>{msg("prefs_answers")}</h3>
          </div>
          <div class="pref">
            <label for="answer-language">{msg("prefs_answer_language")}</label>
            <Popup
              kind="language"
              id="answer-language"
              disabled={!preferences()}
              label={msg("prefs_answer_language")}
              trigger={<span>{answerLabel(preferences()?.answerLanguage ?? "question")}</span>}
              content={(close) => (
                <For each={answerValues}>
                  {(value) => (
                    <button
                      type="button"
                      role="menuitemradio"
                      class="menu-item"
                      tabindex={-1}
                      value={value}
                      aria-checked={preferences()?.answerLanguage === value ? "true" : "false"}
                      onClick={() => {
                        close();
                        update({ answerLanguage: value });
                      }}
                    >
                      <span class="menu-check">
                        <Icon name="check" size={15} />
                      </span>
                      {answerLabel(value)}
                    </button>
                  )}
                </For>
              )}
            />
          </div>
          <p class="hint">{msg("prefs_answer_hint")}</p>
          <div class="pref">
            <label for="system-prompt">{msg("prefs_prompt")}</label>
            <Show when={prompt() !== null}>
              <SystemPrompt
                saved={prompt() ?? ""}
                onSave={(systemPrompt) => update({ systemPrompt })}
              />
            </Show>
          </div>
          <p class="hint" id="system-prompt-hint">
            {msg("prefs_prompt_hint")}
          </p>
        </div>
      </div>
    </>
  );
};
