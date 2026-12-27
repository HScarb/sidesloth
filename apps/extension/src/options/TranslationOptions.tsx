import { type Component, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import {
  ANSWER_LANGUAGES,
  loadPreferences,
  outputLang,
  type Preferences,
  watchPreferences,
} from "../platform/preferences";
import {
  MAX_CONCURRENCY,
  TRANSLATION_LANGUAGES,
  type TranslationSettings,
} from "../platform/translation-settings";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { Popup } from "../ui/Popup";

function answerLabel(preferences: Preferences) {
  const { tag } = outputLang(preferences);
  // A browser locale need not be one of the fixed answer languages.
  return Object.hasOwn(ANSWER_LANGUAGES, tag)
    ? ANSWER_LANGUAGES[tag as keyof typeof ANSWER_LANGUAGES]
    : (new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag);
}

const valid = (value: string) =>
  /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_CONCURRENCY;

export const TranslationOptions: Component<{
  settings: TranslationSettings;
  onUpdate: (change: Partial<TranslationSettings>) => Promise<void>;
}> = (props) => {
  const [answer, setAnswer] = createSignal<string | null>();
  const [draft, setDraft] = createSignal<string | null>(null);
  const invalid = createMemo(() => draft() !== null && !valid(draft() ?? ""));
  let edit = 0;
  onSettled(() => {
    let pending = true;
    const stop = watchPreferences((next) => {
      pending = false;
      setAnswer(answerLabel(next));
    });
    void loadPreferences().then(
      (read) => {
        if (pending) setAnswer(answerLabel(read));
      },
      () => {
        if (pending) setAnswer(null);
      },
    );
    return () => {
      pending = false;
      edit++;
      stop();
    };
  });
  const target = () => {
    const value = props.settings.language;
    return value === "answer" ? answer() : ANSWER_LANGUAGES[value];
  };
  const label = (value: TranslationSettings["language"]) =>
    value === "answer"
      ? msg("options_translation_answer", answer() ?? "")
      : ANSWER_LANGUAGES[value];

  // A first digit can be valid even when the complete number is not. Commit only
  // on change or Enter; an older write must not replace a newer edit.
  const commit = async (value: string) => {
    if (!valid(value)) return;
    const current = ++edit;
    await props.onUpdate({ concurrency: Number(value) });
    if (edit === current) setDraft(null);
  };

  return (
    <details class="translation adv">
      <summary>
        <span class="chev">
          <Icon name="right" size={14} />
        </span>
        <span>{msg("options_translation_settings")}</span>
        <span class="translation-status">
          <span>{target()}</span>
          <span>{msg("options_translation_limit", String(props.settings.concurrency))}</span>
        </span>
      </summary>
      <p class="hint">{msg("options_translation_disclosure")}</p>
      <div class="adv-body">
        <label for="translation-language">{msg("options_translation_language")}</label>
        <Show
          when={answer()}
          fallback={
            <Show when={answer() === null}>
              <p class="notice bad" role="alert">
                {msg("options_translation_unreadable")}
              </p>
            </Show>
          }
        >
          <Popup
            kind="language"
            id="translation-language"
            label={msg("options_translation_language")}
            trigger={<span>{label(props.settings.language)}</span>}
            content={(close) => (
              <For each={TRANSLATION_LANGUAGES}>
                {(language) => (
                  <button
                    type="button"
                    role="menuitemradio"
                    class="menu-item"
                    tabindex={-1}
                    value={language}
                    aria-checked={props.settings.language === language ? "true" : "false"}
                    onClick={() => {
                      close();
                      void props.onUpdate({ language });
                    }}
                  >
                    <span class="menu-check">
                      <Icon name="check" size={15} />
                    </span>
                    {label(language)}
                  </button>
                )}
              </For>
            )}
          />
        </Show>
        <label for="translation-concurrency">{msg("options_translation_concurrency")}</label>
        <div>
          <div class="batch-limit">
            <input
              id="translation-concurrency"
              class={["inp", { bad: invalid() }]}
              type="number"
              inputmode="numeric"
              min="1"
              max={MAX_CONCURRENCY}
              step="1"
              required
              value={draft() ?? String(props.settings.concurrency)}
              aria-invalid={invalid() ? "true" : "false"}
              aria-describedby={invalid() ? "translation-error" : "translation-limit-hint"}
              onInput={(event) => {
                edit++;
                setDraft(event.currentTarget.value);
              }}
              onChange={(event) => void commit(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commit(event.currentTarget.value);
                } else if (event.key === "Escape") {
                  edit++;
                  setDraft(null);
                }
              }}
            />
            {msg("options_translation_batches")}
          </div>
          <Show when={invalid()}>
            <p class="hint" role="alert" id="translation-error">
              {msg("options_translation_invalid")}
            </p>
          </Show>
          <p class="hint" id="translation-limit-hint">
            {msg("options_translation_limit_hint")}
          </p>
        </div>
      </div>
      <p class="hint">{msg("options_translation_changes")}</p>
    </details>
  );
};
