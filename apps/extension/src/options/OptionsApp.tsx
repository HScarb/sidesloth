import { type Component, createSignal, Match, onSettled, Show, Switch } from "solid-js";
import { browser } from "wxt/browser";
import { Icon } from "../ui/Icon";
import { msg } from "../ui/i18n";
import { createOptions, OptionsContext } from "./controller";
import { DataPage } from "./DataPage";
import { ModelsPage } from "./ModelsPage";
import { PreferencesPage } from "./PreferencesPage";

export type Page = "models" | "preferences" | "data";
const pageOf = (hash: string): Page =>
  hash.startsWith("#/data") ? "data" : hash.startsWith("#/preferences") ? "preferences" : "models";

/** The options page: hash routes #/models, #/preferences and #/data, no router library. */
export const OptionsApp: Component = () => {
  const [hash, setHash] = createSignal(location.hash);
  const page = () => pageOf(hash());
  const options = createOptions(() => /^#\/models\/connect\/([a-f0-9-]{36})$/.exec(hash())?.[1]);
  onSettled(() => {
    const follow = () => setHash(location.hash);
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  });
  const version = () => {
    try {
      return browser.runtime.getManifest().version;
    } catch {
      return "";
    }
  };

  return (
    <OptionsContext value={options}>
      <div class="opt" data-view={options.state.view}>
        <nav class="side" aria-label={msg("options_nav")}>
          <div class="brand">
            <img class="on-light" src="/brand/mark.svg" width="24" height="24" alt="" />
            <img class="on-dark" src="/brand/mark-dark.svg" width="24" height="24" alt="" />
            <span>{msg("app_name")}</span>
          </div>
          <a href="#/models" aria-current={page() === "models" ? "page" : undefined}>
            <Icon name="models" />
            <span>{msg("options_nav_models")}</span>
          </a>
          <a href="#/preferences" aria-current={page() === "preferences" ? "page" : undefined}>
            <Icon name="sliders" />
            <span>{msg("options_nav_preferences")}</span>
          </a>
          <a href="#/data" aria-current={page() === "data" ? "page" : undefined}>
            <Icon name="qa" />
            <span>{msg("options_nav_data")}</span>
          </a>
          <Show when={version()}>
            <div class="ver">{msg("options_version", version())}</div>
          </Show>
        </nav>
        <div class="main">
          <Switch>
            <Match when={page() === "data"}>
              <DataPage />
            </Match>
            <Match when={page() === "preferences"}>
              <PreferencesPage />
            </Match>
            <Match when={page() === "models"}>
              <ModelsPage />
            </Match>
          </Switch>
        </div>
        <Show when={options.state.toast}>
          <div class="toast" role="status">
            {options.state.toast}
          </div>
        </Show>
      </div>
    </OptionsContext>
  );
};
