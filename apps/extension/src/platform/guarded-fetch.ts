// The only fetch the model gateway gets in the extension. Before every request
// it checks that the destination is the configured provider's origin and that
// the user granted that origin; otherwise nothing is sent. Redirects fail.
import { FetchBlockedError } from "@sidesloth/llm";
import { browser } from "wxt/browser";
import { providerOrigins, type SettingsRead } from "./settings";

export function createGuardedFetch(
  settings: () => SettingsRead | Promise<SettingsRead>,
  send: typeof fetch = globalThis.fetch.bind(globalThis),
): typeof fetch {
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    const read = await settings();
    const provider = read.status === "ok" ? read.settings.provider : null;
    if (!provider) throw new FetchBlockedError("no provider is configured");
    const allowed = new URL(provider.baseURL).origin;
    if (target.origin !== allowed) {
      throw new FetchBlockedError("the destination is not the configured provider");
    }
    const granted = await browser.permissions
      .contains({ origins: providerOrigins(provider.baseURL) })
      .catch(() => false);
    if (!granted) throw new FetchBlockedError("the provider's origin is not granted");
    if (input instanceof Request) return send(new Request(input, { ...init, redirect: "error" }));
    return send(input, { ...init, redirect: "error" });
  };
}
