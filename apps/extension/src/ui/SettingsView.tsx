import { checkProvider, type ProviderConfig, providerConfigSchema } from "@sidesloth/llm";
import { type Component, createSignal, createStore, onSettled, Show } from "solid-js";
import { createGuardedFetch } from "../platform/guarded-fetch";
import {
  clearApiKey,
  hasProviderAccess,
  loadSettings,
  requestProviderAccess,
  type SettingsRead,
  saveProvider,
  saveToolSupport,
  watchSettings,
} from "../platform/settings";
import { errorMessage } from "./errors";
import { type MessageKey, msg } from "./i18n";

type Form = { baseURL: string; apiKey: string; mainModel: string; cheapModel: string };
type Notice = { key: MessageKey; arg?: string; tone: "ok" | "warn" };

const input = "rounded-lg px-3 py-2";

/** Lazy-loaded: the provider form, test connection and clear key. */
const SettingsView: Component<{ onClearChats: () => Promise<void> }> = (props) => {
  const [read, setRead] = createSignal<SettingsRead | null>(null);
  const [form, setForm] = createStore<Form>({
    baseURL: "",
    apiKey: "",
    mainModel: "",
    cheapModel: "",
  });
  const [notice, setNotice] = createSignal<Notice | null>(null);
  const [testing, setTesting] = createSignal(false);
  const [granted, setGranted] = createSignal<boolean | null>(null);
  const saved = () => {
    const current = read();
    return current?.status === "ok" ? current.settings.provider : null;
  };
  let run = 0;
  let closed = false;
  let probe: AbortController | undefined;

  const refreshGrant = async (provider: ProviderConfig | null) => {
    if (!provider) return setGranted(null);
    const current = ++run;
    const ok = await hasProviderAccess(provider.baseURL);
    if (current === run) setGranted(ok);
  };

  const load = async () => {
    const first = await loadSettings();
    if (closed) return;
    setRead(first);
    const provider = first.status === "ok" ? first.settings.provider : null;
    if (provider) {
      // The key itself is never put back into the page; an empty field keeps it.
      setForm((f) => {
        f.baseURL = provider.baseURL;
        f.apiKey = "";
        f.mainModel = provider.mainModel;
        f.cheapModel = provider.cheapModel ?? "";
      });
    }
    void refreshGrant(provider);
  };

  onSettled(() => {
    const stop = watchSettings((next) => {
      probe?.abort();
      probe = undefined;
      setTesting(false);
      setRead(next);
      void refreshGrant(next.status === "ok" ? next.settings.provider : null);
    });
    void load();
    return () => {
      closed = true;
      probe?.abort();
      run++;
      stop();
    };
  });

  const setField = (field: keyof Form, value: string) =>
    setForm((f) => {
      f[field] = value;
    });

  /** An empty key field keeps the saved key, but only for the origin it was saved for. */
  const keptKey = () => {
    const provider = saved();
    if (!provider) return "";
    try {
      const same = new URL(provider.baseURL).origin === new URL(form.baseURL.trim()).origin;
      return same ? provider.apiKey : "";
    } catch {
      return "";
    }
  };

  const entered = (): ProviderConfig | null => {
    const parsed = providerConfigSchema.safeParse({
      kind: "openai-compatible",
      baseURL: form.baseURL.trim(),
      apiKey: form.apiKey.trim() || keptKey(),
      mainModel: form.mainModel.trim(),
      cheapModel: form.cheapModel.trim() || null,
    });
    return parsed.success ? parsed.data : null;
  };

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const provider = entered();
    if (!provider) return setNotice({ key: "settings_invalid", tone: "warn" });
    const dropped = !form.apiKey.trim() && !!saved()?.apiKey && !provider.apiKey;
    // The permission request is the first call in the gesture; the save runs
    // alongside it so an unanswered prompt never blocks saving.
    const access = requestProviderAccess(provider.baseURL);
    const { keyCleared } = await saveProvider(provider);
    setField("apiKey", "");
    setNotice(
      keyCleared || dropped
        ? { key: "settings_key_cleared", tone: "warn" }
        : { key: "settings_saved", tone: "ok" },
    );
    setGranted(await access);
  };

  const grant = async () => {
    const provider = saved();
    if (!provider) return;
    setGranted(await requestProviderAccess(provider.baseURL));
  };

  const test = async () => {
    const provider = saved();
    if (!provider) return setNotice({ key: "settings_save_first", tone: "warn" });
    if (probe) return;
    probe = new AbortController();
    const { signal } = probe;
    setTesting(true);
    setNotice(null);
    const result = await checkProvider(provider, {
      fetch: createGuardedFetch(loadSettings),
      signal,
    });
    if (signal.aborted) return;
    const stored = result.ok && (await saveToolSupport(provider, result.toolCalls));
    if (signal.aborted) return;
    probe = undefined;
    setTesting(false);
    if (!result.ok) return setNotice({ key: errorMessage[result.error.kind], tone: "warn" });
    if (!stored) return setNotice({ key: "error_settings_unreadable", tone: "warn" });
    setNotice(
      result.toolCalls
        ? { key: "settings_test_ok", arg: result.model, tone: "ok" }
        : { key: "settings_test_no_tools", tone: "warn" },
    );
  };

  const clearChats = async () => {
    setNotice(null);
    try {
      await props.onClearChats();
      if (!closed) setNotice({ key: "settings_chats_cleared", tone: "ok" });
    } catch {
      if (!closed) setNotice({ key: "error_history", tone: "warn" });
    }
  };

  const clear = async () => {
    await clearApiKey();
    setField("apiKey", "");
    setNotice({ key: "settings_key_cleared_done", tone: "ok" });
  };

  return (
    <section class="grid gap-4 text-sm" aria-labelledby="settings-title">
      <h2 id="settings-title" class="text-base font-semibold">
        {msg("settings_title")}
      </h2>
      <Show when={read()?.status === "unreadable"}>
        <p data-settings-unreadable>{msg("settings_unreadable")}</p>
      </Show>
      <form class="grid gap-3" onSubmit={save}>
        <label class="grid gap-1 font-medium">
          {msg("field_base_url")}
          <input
            name="baseURL"
            class={input}
            inputmode="url"
            placeholder="https://api.openai.com/v1"
            value={form.baseURL}
            onInput={(e) => setField("baseURL", e.currentTarget.value)}
          />
        </label>
        <label class="grid gap-1 font-medium">
          {msg("field_api_key")}
          <input
            name="apiKey"
            type="password"
            autocomplete="off"
            class={input}
            placeholder={saved()?.apiKey ? msg("field_api_key_saved") : ""}
            value={form.apiKey}
            onInput={(e) => setField("apiKey", e.currentTarget.value)}
          />
        </label>
        <label class="grid gap-1 font-medium">
          {msg("field_main_model")}
          <input
            name="mainModel"
            class={input}
            value={form.mainModel}
            onInput={(e) => setField("mainModel", e.currentTarget.value)}
          />
        </label>
        <label class="grid gap-1 font-medium">
          {msg("field_cheap_model")}
          <input
            name="cheapModel"
            class={input}
            value={form.cheapModel}
            onInput={(e) => setField("cheapModel", e.currentTarget.value)}
          />
        </label>
        <div class="flex flex-wrap gap-2">
          <button type="submit" class="btn-primary">
            {msg("settings_save")}
          </button>
          <button
            type="button"
            class="btn-secondary"
            disabled={!saved() || testing()}
            onClick={test}
          >
            {testing() ? msg("settings_testing") : msg("settings_test")}
          </button>
          <button type="button" class="btn-secondary" disabled={!saved()?.apiKey} onClick={clear}>
            {msg("settings_clear_key")}
          </button>
        </div>
      </form>
      <Show when={notice()}>
        {(current) => (
          <p data-notice={current().key} role="status">
            {current().arg ? msg(current().key, current().arg ?? "") : msg(current().key)}
          </p>
        )}
      </Show>
      <Show when={saved() && granted() === false}>
        <div class="grid gap-2" data-access-needed>
          <p>{msg("settings_access_needed")}</p>
          <button type="button" class="btn-secondary justify-self-start" onClick={grant}>
            {msg("settings_access_grant")}
          </button>
        </div>
      </Show>
      <button type="button" class="btn-secondary justify-self-start" onClick={clearChats}>
        {msg("settings_clear_chats")}
      </button>
      <ul class="grid list-disc gap-1 ps-5 text-muted">
        <li>{msg("settings_key_note")}</li>
        <Show when={!form.cheapModel.trim()}>
          <li>{msg("settings_cheap_note")}</li>
        </Show>
        <li>{msg("settings_ollama_note")}</li>
      </ul>
    </section>
  );
};

export default SettingsView;
