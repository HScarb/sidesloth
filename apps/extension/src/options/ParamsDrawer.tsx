import {
  defaultPrefs,
  effectiveEffort,
  effortOptions,
  type Model,
  type ModelPrefs,
  modelInfo,
  PROTOCOLS,
  type Provider,
  parseExtraBody,
  reasoningSupport,
  type Tri,
  testedTools,
} from "@sidesloth/llm";
import { type Component, createMemo, For, onSettled, Show, useContext } from "solid-js";
import { withFacts } from "../platform/model-facts";
import { Icon } from "../ui/Icon";
import { type MessageKey, msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { flag, formatTokens, protocolName } from "./format";

const CONTEXT_CHIPS = [32_768, 131_072, 200_000, 1_048_576];
const TRI: readonly [Tri, MessageKey][] = [
  ["auto", "options_tri_auto"],
  ["yes", "options_tri_yes"],
  ["no", "options_tri_no"],
];

/** The reason extraBody cannot be saved, or "" when it can. */
export function extraBodyError(text: string): string {
  if (parseExtraBody(text) !== null) return "";
  try {
    JSON.parse(text);
    return msg("options_extra_not_object");
  } catch (error) {
    return msg("options_extra_invalid", error instanceof Error ? error.message : "");
  }
}

const detected = (value: boolean | undefined) =>
  msg(value === undefined ? "options_unknown" : value ? "options_tri_yes" : "options_tri_no");

const digits = (input: HTMLInputElement) => {
  const text = input.value.replace(/\D/g, "");
  input.value = text;
  const n = Number(text);
  return text && n > 0 ? n : null;
};

const Drawer: Component<{ provider: Provider; model: Model }> = (props) => {
  const options = useContext(OptionsContext);
  const pid = () => props.provider.id;
  const prefs = () => props.model.prefs;
  const set = <K extends keyof ModelPrefs>(key: K, value: ModelPrefs[K]) =>
    options.setPrefs(pid(), props.model.id, (p) => ({ ...p, [key]: value }));
  const close = () =>
    options.setState((s) => {
      s.drawer = null;
    });
  const model = createMemo(() => withFacts(props.provider, props.model));
  const info = createMemo(() => modelInfo(model()));
  const effort = () => effectiveEffort(model(), props.provider, options.state.choice);
  const levels = createMemo(() => effortOptions(model(), props.provider));
  const auto = (key: "tools" | "reasoning" | "images" | "pdf") => {
    const test =
      key === "tools"
        ? testedTools(model(), options.state.status[pid()]?.models[props.model.id], props.provider)
        : undefined;
    const value = test ?? info()[key];
    if (value === undefined) return msg("options_unknown");
    const source =
      test !== undefined
        ? "options_from_test"
        : props.model.info[key] !== undefined
          ? "options_from_list"
          : "options_from_catalog";
    return msg(source, detected(value));
  };
  const configured = () => PROTOCOLS.filter((p) => props.provider.endpoints[p]);
  const extraError = () => extraBodyError(prefs().extraBody);
  let closeButton: HTMLButtonElement | undefined;

  onSettled(() => {
    closeButton?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const tri = (key: "tools" | "reasoning" | "images" | "pdf", label: MessageKey) => (
    <div class="cap">
      <span class="lb">{msg(label)}</span>
      <fieldset class="seg">
        <legend class="sr-only">{msg(label)}</legend>
        <For each={TRI}>
          {([value, name]) => (
            <button
              type="button"
              aria-pressed={flag(prefs()[key] === value)}
              onClick={() => set(key, value)}
            >
              {msg(name)}
            </button>
          )}
        </For>
      </fieldset>
      <span class="sub">{auto(key)}</span>
    </div>
  );

  const slider = (key: "temperature" | "topP", label: MessageKey, max: number, step: number) => (
    <div class="f">
      <span class="lb">{msg(label)}</span>
      <div class="slide">
        <label class="ck">
          <input
            type="checkbox"
            checked={prefs()[key] !== null}
            data-send={key}
            onChange={(e) => set(key, e.currentTarget.checked ? 1 : null)}
          />
          {msg("options_send")}
        </label>
        <input
          type="range"
          min="0"
          max={max}
          step={step}
          value={prefs()[key] ?? 1}
          disabled={prefs()[key] === null}
          aria-label={msg(label)}
          onInput={(e) => set(key, Number(e.currentTarget.value))}
        />
        <output>{prefs()[key] ?? msg("options_not_sent")}</output>
      </div>
    </div>
  );

  return (
    <>
      <button
        type="button"
        class="scrim"
        tabindex="-1"
        aria-label={msg("options_close")}
        onClick={close}
      />
      <aside
        class="drawer"
        role="dialog"
        aria-modal="true"
        aria-label={msg("options_params_named", props.model.id)}
        data-drawer
      >
        <div class="dr-head">
          <div class="t">
            <h2 class="mono">{props.model.id}</h2>
            <p>{msg("options_params_lead", props.provider.name)}</p>
          </div>
          <button
            type="button"
            class="icon-btn"
            title={msg("options_copy_id")}
            aria-label={msg("options_copy_id")}
            onClick={() =>
              void navigator.clipboard
                ?.writeText(props.model.id)
                .then(() => options.toast(msg("options_copied")))
                .catch(() => undefined)
            }
          >
            <Icon name="copy" size={16} />
          </button>
          <button
            type="button"
            class="icon-btn"
            aria-label={msg("options_close")}
            ref={(el) => {
              closeButton = el;
            }}
            onClick={close}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        <div class="dr-body">
          <div class="dr-grp">
            <div class="f">
              <label for="p-display">{msg("options_display_name")}</label>
              <input
                class="inp"
                id="p-display"
                value={prefs().displayName}
                placeholder={info().name ?? props.model.id}
                onInput={(e) => set("displayName", e.currentTarget.value)}
              />
              <span class="sub">{msg("options_display_name_hint")}</span>
            </div>
            <div class="f">
              <span class="lb">{msg("options_protocol")}</span>
              <fieldset class="seg">
                <legend class="sr-only">{msg("options_protocol")}</legend>
                <button
                  type="button"
                  aria-pressed={flag(prefs().protocol === "auto")}
                  onClick={() => set("protocol", "auto")}
                >
                  {msg("options_protocol_auto")}
                </button>
                <For each={configured()}>
                  {(protocol) => (
                    <button
                      type="button"
                      aria-pressed={flag(prefs().protocol === protocol)}
                      onClick={() => set("protocol", protocol)}
                    >
                      {msg(protocolName[protocol])}
                    </button>
                  )}
                </For>
              </fieldset>
              <span class="sub">
                {msg("options_protocol_hint", msg(protocolName[props.provider.protocol]))}
              </span>
            </div>
          </div>
          <div class="dr-grp">
            <h3>{msg("options_capabilities")}</h3>
            {tri("tools", "options_tools")}
            {tri("reasoning", "options_reasoning")}
            {tri("images", "options_images")}
            {tri("pdf", "options_pdf")}
          </div>
          <div class="dr-grp">
            <h3>{msg("options_length")}</h3>
            <div class="f">
              <label for="p-context">{msg("options_context_window")}</label>
              <input
                class="inp mono"
                id="p-context"
                inputmode="numeric"
                value={prefs().contextWindow ?? ""}
                placeholder={
                  info().contextWindow ? String(info().contextWindow) : msg("options_unknown")
                }
                onInput={(e) => set("contextWindow", digits(e.currentTarget))}
              />
              <div class="chips">
                <For each={CONTEXT_CHIPS}>
                  {(n) => (
                    <button
                      type="button"
                      class="chip"
                      aria-pressed={flag(prefs().contextWindow === n)}
                      onClick={() => set("contextWindow", n)}
                    >
                      {formatTokens(n)}
                    </button>
                  )}
                </For>
              </div>
              <span class="sub">{msg("options_context_hint")}</span>
            </div>
            <div class="f">
              <label for="p-output">{msg("options_max_output")}</label>
              <input
                class="inp mono"
                id="p-output"
                inputmode="numeric"
                value={prefs().maxOutput ?? ""}
                placeholder={
                  info().maxOutput
                    ? String(info().maxOutput)
                    : msg("options_max_output_placeholder")
                }
                onInput={(e) => set("maxOutput", digits(e.currentTarget))}
              />
              <span class="sub">{msg("options_max_output_hint")}</span>
            </div>
          </div>
          <div class="dr-grp">
            <h3>{msg("options_sampling")}</h3>
            {slider("temperature", "options_temperature", 2, 0.1)}
            {slider("topP", "options_top_p", 1, 0.05)}
            <div class="f">
              <span class="lb">{msg("options_effort")}</span>
              <fieldset class="seg" data-effort>
                <legend class="sr-only">{msg("options_effort")}</legend>
                <For each={[null, ...levels()]}>
                  {(value) => (
                    <button
                      type="button"
                      aria-pressed={flag(effort() === value)}
                      onClick={() => void options.setEffort(pid(), props.model.id, value)}
                    >
                      {msg(value ? `effort_${value}` : "effort_default")}
                    </button>
                  )}
                </For>
              </fieldset>
              <span class="sub">
                {msg(
                  reasoningSupport(model()) === false
                    ? "options_effort_off"
                    : !levels().length
                      ? "options_effort_levelless"
                      : info().efforts === undefined
                        ? "options_effort_unknown"
                        : "options_effort_hint",
                )}
              </span>
            </div>
          </div>
          <div class="dr-grp">
            <h3>{msg("options_extra_body")}</h3>
            <div class="f">
              <textarea
                class={["inp mono", { bad: !!extraError() }]}
                rows="4"
                placeholder='{"top_k": 20}'
                aria-label={msg("options_extra_body")}
                spellcheck="false"
                value={prefs().extraBody}
                onInput={(e) => set("extraBody", e.currentTarget.value)}
              />
              <span
                class={["sub", { err: !!extraError() }]}
                data-extra-error={flag(!!extraError())}
              >
                {extraError() || msg("options_extra_hint")}
              </span>
            </div>
          </div>
        </div>
        <div class="dr-foot">
          <p>{msg("options_params_saved_with")}</p>
          <button
            type="button"
            class="btn btn-ghost"
            onClick={() => options.setPrefs(pid(), props.model.id, () => defaultPrefs())}
          >
            {msg("options_reset")}
          </button>
          <button type="button" class="btn btn-primary" onClick={close}>
            {msg("options_done")}
          </button>
        </div>
      </aside>
    </>
  );
};

/** Model parameters: saved with the provider, except reasoning effort, which applies at once. */
export const ParamsDrawer: Component = () => {
  const options = useContext(OptionsContext);
  const found = () => {
    const at = options.state.drawer;
    if (!at) return null;
    const provider = options.state.draft.providers.find((p) => p.id === at.provider);
    const model = provider?.models.find((m) => m.id === at.model);
    return provider && model ? { provider, model } : null;
  };
  return (
    <Show when={found()} keyed>
      {(f) => <Drawer provider={f.provider} model={f.model} />}
    </Show>
  );
};
