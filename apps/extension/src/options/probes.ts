// Detection, model lists and tests. Each starts from a click whose first call
// is the permission request for the draft provider's origins (unsaved
// providers can be tested), and runs in this page through the guarded fetch.
// Test results go to provider-status through its queue; detection results
// stay on the page until the user adopts them.
import {
  type ApiKey,
  deriveEndpoint,
  isHttpUrl,
  type ModelStatus,
  PROTOCOLS,
  type Protocol,
  type Provider,
  type ProviderStatus,
  protocolOf,
  providerOrigins,
  secretsOf,
  type TestResult,
} from "@sidesloth/llm";
import { createGuardedFetch } from "../platform/guarded-fetch";
import { requestOrigins, updateStatus } from "../platform/settings";
import { msg } from "../ui/i18n";
import type { Drafts } from "./drafts";
import { errorText } from "./format";
import { hostOf, inGroups, mergeListed, newModel } from "./rules";
import { type Lane, type OptionsStore, plain } from "./state";

/** "Test enabled" runs this many at once. */
export const GROUP = 3;

const loadNet = () => import("./net");

function withEntry(
  status: ProviderStatus,
  provider: string,
  kind: "keys" | "models",
  id: string,
  result: TestResult | ModelStatus,
): ProviderStatus {
  const entry = status[provider] ?? { keys: {}, models: {} };
  return { ...status, [provider]: { ...entry, [kind]: { ...entry[kind], [id]: result } } };
}

export function createProbes(store: OptionsStore, drafts: Drafts) {
  const { state, setState, toast } = store;
  const detectRuns: Record<string, number> = {};

  const current = (id: string) => {
    const provider = drafts.find(state.draft, id);
    return provider ? plain(provider) : null;
  };
  /** The URL field: typed text, else the default protocol's endpoint. */
  const urlOf = (id: string, provider: Provider) =>
    state.urls[id] ?? provider.endpoints[provider.protocol] ?? "";

  const originsFor = (provider: Provider, url?: string) => {
    const origins = new Set(providerOrigins(provider));
    if (url && isHttpUrl(url)) origins.add(new URL(url).origin);
    return [...origins];
  };

  /** The selected provider's origins, for the permission notice. */
  const selectedOrigins = () => {
    const provider = state.selected ? drafts.find(state.draft, state.selected) : undefined;
    if (!provider) return [];
    return originsFor(provider, (state.urls[provider.id] ?? "").trim());
  };

  const allowed = async (access: Promise<boolean>, origins: readonly string[]) => {
    const ok = await access;
    void store.checkGrants(selectedOrigins());
    if (!ok && !store.isClosed())
      toast(msg("options_access_denied", origins.map(hostOf).join(", ")));
    return ok;
  };

  const setRunning = (id: string, marks: readonly string[], on: boolean) =>
    setState((s) => {
      const running = { ...s.running[id] };
      for (const mark of marks) {
        if (on) running[mark] = true;
        else delete running[mark];
      }
      s.running[id] = running;
    });

  const grant = async (id: string) => {
    const provider = current(id);
    if (!provider) return;
    const origins = originsFor(provider, urlOf(id, provider).trim());
    await allowed(requestOrigins(origins), origins);
  };

  const detect = async (id: string) => {
    const provider = current(id);
    if (!provider) return;
    const manual = !!state.manual[id];
    const url = manual ? undefined : urlOf(id, provider).trim();
    if (!manual && !isHttpUrl(url ?? "")) return toast(msg("options_url_first"));
    const origins = originsFor(provider, url);
    if (!origins.length) return toast(msg("options_url_first"));
    const access = requestOrigins(origins);
    const run = (detectRuns[id] ?? 0) + 1;
    detectRuns[id] = run;
    const probe = state.probe[id]?.trim() || undefined;
    const lanes: Lane[] = PROTOCOLS.flatMap((protocol) => {
      const endpoint = url ? deriveEndpoint(url, protocol) : provider.endpoints[protocol];
      return endpoint ? [{ protocol, endpoint, state: "run" as const }] : [];
    });
    setState((s) => {
      s.detect[id] = { running: true, lanes, model: probe ?? null, adopted: false };
    });
    const stale = () => store.isClosed() || detectRuns[id] !== run || !state.detect[id];
    if (!(await allowed(access, origins))) {
      if (!stale())
        setState((s) => {
          delete s.detect[id];
        });
      return;
    }
    const enabled = provider.models.filter((m) => m.enabled).map((m) => m.id);
    const rest = provider.models.filter((m) => !m.enabled).map((m) => m.id);
    const net = await loadNet();
    const results = await net.detect({
      provider,
      url,
      model: probe,
      candidates: [...enabled, ...rest],
      fetch: createGuardedFetch(() => origins),
    });
    if (stale()) return;
    const secrets = secretsOf(provider);
    setState((s) => {
      s.detect[id] = {
        running: false,
        adopted: false,
        model: probe ?? null,
        lanes: results.map((d): Lane => {
          const base = { protocol: d.protocol, endpoint: d.endpoint };
          if (d.error === undefined) return { ...base, state: "ok", ms: d.ms };
          return {
            ...base,
            state: "bad",
            error: errorText(d.error, d.endpoint, secrets),
            network: d.error?.kind === "network",
          };
        }),
      };
    });
  };

  /** Writes the answering protocols' endpoints and the default protocol into the draft. */
  const adopt = (id: string) => {
    const found = state.detect[id];
    const provider = drafts.find(state.draft, id);
    if (!found || !provider) return;
    const ok = found.lanes.filter((l) => l.state === "ok");
    if (!ok.length) return;
    const endpoints: Partial<Record<Protocol, string>> = {};
    for (const lane of ok) endpoints[lane.protocol] = lane.endpoint;
    const answered = (p: Protocol) => endpoints[p] !== undefined;
    const openai = ok.some((l) => new URL(l.endpoint).hostname === "api.openai.com");
    // openai-compatible sends max_tokens, which OpenAI's reasoning models refuse.
    const protocol: Protocol =
      openai && answered("responses")
        ? "responses"
        : answered(provider.protocol)
          ? provider.protocol
          : (PROTOCOLS.find(answered) ?? provider.protocol);
    drafts.edit(id, (p) => {
      p.endpoints = endpoints;
      p.protocol = protocol;
    });
    setState((s) => {
      delete s.urls[id];
      const d = s.detect[id];
      if (d) d.adopted = true;
    });
  };

  const fetchModels = async (id: string) => {
    const provider = current(id);
    if (!provider) return;
    const origins = originsFor(provider);
    if (!origins.length) return toast(msg("options_url_first"));
    const access = requestOrigins(origins);
    setState((s) => {
      s.fetching[id] = true;
    });
    const done = () =>
      setState((s) => {
        delete s.fetching[id];
      });
    if (!(await allowed(access, origins))) return done();
    const net = await loadNet();
    const fetch = createGuardedFetch(() => origins);
    const order = [
      provider.protocol,
      ...PROTOCOLS.filter((p) => p !== provider.protocol && provider.endpoints[p]),
    ];
    let result: Awaited<ReturnType<typeof net.listModels>> | null = null;
    for (const protocol of order) {
      result = await net.listModels(provider, protocol, { fetch });
      if (result.ok) break;
    }
    if (store.isClosed()) return;
    done();
    if (!result?.ok) {
      const error = result ? result.error : null;
      toast(
        msg(
          "options_fetch_failed",
          errorText(error, provider.endpoints[provider.protocol], secretsOf(provider)),
        ),
      );
      return;
    }
    // Compared with the draft as it is now: the user may have changed it meanwhile.
    const latest = drafts.find(state.draft, id);
    if (!latest) return;
    const first = latest.fetchedAt === null;
    const merged = mergeListed(plain(latest.models), result.models);
    const fetchedAt = Date.now();
    drafts.edit(id, (p) => {
      p.models = merged.models;
      p.fetchedAt = fetchedAt;
    });
    setState((s) => {
      s.fresh[id] = first ? [] : merged.added;
      if (first) delete s.diff[id];
      else s.diff[id] = { added: merged.added.length, dropped: merged.dropped };
      if (!merged.models.some((m) => m.enabled)) s.filter = "all";
    });
  };

  const runModelTests = async (
    provider: Provider,
    ids: readonly string[],
    origins: readonly string[],
    access: Promise<boolean>,
  ) => {
    const marks = ids.map((m) => `m:${m}`);
    setRunning(provider.id, marks, true);
    if (!(await allowed(access, origins))) return setRunning(provider.id, marks, false);
    const net = await loadNet();
    const fetch = createGuardedFetch(() => origins);
    const secrets = secretsOf(provider);
    await inGroups(ids, GROUP, async (modelId) => {
      const model = provider.models.find((m) => m.id === modelId);
      if (!model) return;
      const protocol = protocolOf(provider, model);
      const result = await net.testModel({ provider, model, protocol, effort: null }, { fetch });
      const testedAt = Date.now();
      const entry: ModelStatus = result.ok
        ? { ok: true, ms: result.ms, protocol, toolCalls: result.toolCalls, testedAt }
        : {
            ok: false,
            error: errorText(result.error, provider.endpoints[protocol], secrets),
            protocol,
            testedAt,
          };
      await updateStatus((s) => withEntry(s, provider.id, "models", modelId, entry)).catch(() =>
        toast(msg("options_status_failed")),
      );
      if (store.isClosed()) return;
      setRunning(provider.id, [`m:${modelId}`], false);
      void store.refreshStatus();
    });
  };

  const testModels = (id: string, ids: readonly string[]) => {
    const provider = current(id);
    if (!provider || !ids.length) return Promise.resolve();
    const origins = originsFor(provider);
    if (!origins.length) {
      toast(msg("options_url_first"));
      return Promise.resolve();
    }
    return runModelTests(provider, ids, origins, requestOrigins(origins));
  };

  /** "Add": the model is added at once and tested if the provider has an address. */
  const addModel = (id: string, modelId: string) => {
    const provider = current(id);
    if (!provider) return Promise.resolve(false);
    const origins = originsFor(provider);
    const access = origins.length ? requestOrigins(origins) : null;
    if (!drafts.addModel(id, modelId)) return Promise.resolve(false);
    if (!access) return Promise.resolve(true);
    const next = { ...provider, models: [newModel(modelId, "manual"), ...provider.models] };
    return runModelTests(next, [modelId], origins, access).then(() => true);
  };

  const runKeyTests = async (
    provider: Provider,
    keys: readonly ApiKey[],
    origins: readonly string[],
    access: Promise<boolean>,
  ) => {
    const marks = keys.map((k) => `k:${k.id}`);
    setRunning(provider.id, marks, true);
    if (!(await allowed(access, origins))) return setRunning(provider.id, marks, false);
    const net = await loadNet();
    const fetch = createGuardedFetch(() => origins);
    const secrets = secretsOf(provider);
    await inGroups(keys, GROUP, async (key) => {
      const result = await net.testKey(provider, key, { fetch });
      const testedAt = Date.now();
      const entry: TestResult = result.ok
        ? { ok: true, ms: result.ms, testedAt }
        : {
            ok: false,
            error: errorText(result.error, provider.endpoints[provider.protocol], secrets),
            testedAt,
          };
      await updateStatus((s) => withEntry(s, provider.id, "keys", key.id, entry)).catch(() =>
        toast(msg("options_status_failed")),
      );
      if (store.isClosed()) return;
      setRunning(provider.id, [`k:${key.id}`], false);
      void store.refreshStatus();
    });
  };

  const testKeys = (id: string, keyIds: readonly string[]) => {
    const provider = current(id);
    if (!provider) return Promise.resolve();
    const keys = provider.keys.filter((k) => keyIds.includes(k.id));
    const origins = originsFor(provider);
    if (!keys.length) return Promise.resolve();
    if (!origins.length) {
      toast(msg("options_url_first"));
      return Promise.resolve();
    }
    return runKeyTests(provider, keys, origins, requestOrigins(origins));
  };

  /** "Test and add": the key joins the draft at once; its full text is never shown again. */
  const addKey = (id: string, label: string, raw: string) => {
    const provider = current(id);
    const text = raw.trim();
    if (!provider || !text) return Promise.resolve();
    const origins = originsFor(provider);
    const access = origins.length ? requestOrigins(origins) : null;
    const key: ApiKey = {
      id: crypto.randomUUID(),
      label: label.trim() || msg("options_key_default", String(provider.keys.length + 1)),
      key: text,
      enabled: true,
    };
    drafts.edit(id, (p) => {
      p.keys.push(key);
    });
    if (!access) {
      toast(msg("options_key_added_untested"));
      return Promise.resolve();
    }
    return runKeyTests({ ...provider, keys: [...provider.keys, key] }, [key], origins, access);
  };

  return {
    selectedOrigins,
    grant,
    detect,
    adopt,
    fetchModels,
    testModels,
    addModel,
    testKeys,
    addKey,
  };
}

export type Probes = ReturnType<typeof createProbes>;
