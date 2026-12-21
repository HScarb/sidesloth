import type { Provider, ProviderStatus } from "@sidesloth/llm";
import { type Component, For, useContext } from "solid-js";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { OptionsContext } from "./controller";
import { flag } from "./format";

type Summary = { dot: "ok" | "warn" | "none" | "off"; text: string; warn: boolean };

export function summarize(provider: Provider, status: ProviderStatus, saved: boolean): Summary {
  if (!saved) return { dot: "none", text: msg("options_unsaved"), warn: false };
  if (!provider.enabled) return { dot: "off", text: msg("options_disabled"), warn: false };
  const results = status[provider.id];
  const badKeys = provider.keys.filter((k) => k.enabled && results?.keys[k.id]?.ok === false);
  const enabled = provider.models.filter((m) => m.enabled);
  const badModels = enabled.filter((m) => results?.models[m.id]?.ok === false);
  if (badKeys.length)
    return { dot: "warn", text: msg("options_bad_keys", String(badKeys.length)), warn: true };
  if (badModels.length)
    return { dot: "warn", text: msg("options_bad_models", String(badModels.length)), warn: true };
  const anyOk =
    Object.values(results?.keys ?? {}).some((r) => r.ok) ||
    Object.values(results?.models ?? {}).some((r) => r.ok);
  return {
    dot: anyOk ? "ok" : "none",
    text: msg("options_summary", String(provider.keys.length), String(enabled.length)),
    warn: false,
  };
}

export const ProviderList: Component = () => {
  const options = useContext(OptionsContext);
  const savedIds = () => new Set(options.state.saved.providers.map((p) => p.id));
  return (
    <aside class="plist" aria-label={msg("options_providers")}>
      <div class="plist-head">
        <h2>{msg("options_providers")}</h2>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          data-add-provider
          onClick={() => options.addProvider()}
        >
          <Icon name="plus" size={14} />
          {msg("options_add")}
        </button>
      </div>
      <For each={options.state.draft.providers}>
        {(provider) => {
          const summary = () =>
            summarize(provider, options.state.status, savedIds().has(provider.id));
          return (
            <button
              type="button"
              class={["pitem", { off: !provider.enabled }]}
              aria-current={flag(options.state.selected === provider.id)}
              onClick={() => options.select(provider.id)}
            >
              <span class={["dot", summary().dot]} aria-hidden="true" />
              <span class="nm">{provider.name.trim() || msg("options_unnamed_provider")}</span>
              <span class={["sub", { warn: summary().warn }]}>{summary().text}</span>
            </button>
          );
        }}
      </For>
    </aside>
  );
};
