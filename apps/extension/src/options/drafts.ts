// Edits to the draft, the save bar, and the settings that apply at once
// (the model in use and reasoning effort). The draft is only written to
// storage by save().
import {
  deriveEndpoint,
  type Effort,
  effortKey,
  isHttpUrl,
  type Model,
  type ModelPrefs,
  type ModelRef,
  type ModelStatus,
  type Protocol,
  type Provider,
  providerOrigins,
  providerSettingsSchema,
} from "@sidesloth/llm";
import { requestOrigins, saveProviders, updateChoice, updateStatus } from "../platform/settings";
import { msg } from "../ui/i18n";
import { withEntry } from "./probes";
import { cleanChoice, cleanStatus, newModel, newProvider, normalize, saveProblem } from "./rules";
import { type OptionsStore, plain } from "./state";

export function createDrafts(store: OptionsStore) {
  const { state, setState, toast } = store;

  const find = (draft: { providers: Provider[] }, id: string) =>
    draft.providers.find((p) => p.id === id);

  /** Change one provider of the draft in place (the store setter's draft). */
  const edit = (id: string, change: (provider: Provider) => void) =>
    setState((s) => {
      const provider = find(s.draft, id);
      if (provider) change(provider);
      s.saveError = null;
    });
  const editModel = (id: string, model: string, change: (model: Model) => void) =>
    edit(id, (p) => {
      const found = p.models.find((m) => m.id === model);
      if (found) change(found);
    });

  const select = (id: string) =>
    setState((s) => {
      s.selected = id;
      s.view = "detail";
      s.filter = "on";
      s.query = "";
    });

  const addProvider = () => {
    const id = crypto.randomUUID();
    setState((s) => {
      s.draft.providers.push(newProvider(id));
      s.selected = id;
      s.view = "detail";
      s.filter = "all";
      s.query = "";
    });
  };

  const deleteProvider = (id: string) => {
    const name = find(state.draft, id)?.name.trim() || msg("options_unnamed_provider");
    const next = state.draft.providers.find((p) => p.id !== id)?.id ?? null;
    setState((s) => {
      s.draft.providers = s.draft.providers.filter((p) => p.id !== id);
      s.selected = next;
      s.view = "list";
      s.drawer = null;
      delete s.detect[id];
      delete s.urls[id];
    });
    toast(msg("options_provider_deleted", name));
  };

  /** The single URL field: it sets the default protocol's endpoint as the user types. */
  const setUrl = (id: string, text: string) => {
    setState((s) => {
      s.urls[id] = text;
      delete s.detect[id];
      s.saveError = null;
      const provider = find(s.draft, id);
      if (!provider) return;
      const endpoint = isHttpUrl(text.trim()) ? deriveEndpoint(text, provider.protocol) : "";
      const endpoints = { ...provider.endpoints };
      if (endpoint) endpoints[provider.protocol] = endpoint;
      else delete endpoints[provider.protocol];
      provider.endpoints = endpoints;
    });
  };

  const urlOf = (provider: Provider) =>
    state.urls[provider.id] ?? provider.endpoints[provider.protocol] ?? "";

  /** Both detection and direct selection use a configured address verbatim. */
  const endpointFor = (provider: Provider, protocol: Protocol) => {
    const url = urlOf(provider).trim();
    return provider.endpoints[protocol] ?? (isHttpUrl(url) ? deriveEndpoint(url, protocol) : "");
  };

  const selectProtocol = (id: string, protocol: Protocol) => {
    const provider = find(state.draft, id);
    if (!provider) return;
    const lane = state.detect[id]?.lanes.find((l) => l.protocol === protocol && l.state === "ok");
    // Even clicking the checked radio can pick up a successful /v1 retry.
    const endpoint = lane?.endpoint ?? endpointFor(provider, protocol);
    const url = urlOf(provider);
    setState((s) => {
      const p = find(s.draft, id);
      if (!p) return;
      p.protocol = protocol;
      if (endpoint) {
        p.endpoints[protocol] = endpoint;
        // Keep the original base for further switches, unless this API has a different address.
        if (deriveEndpoint(url, protocol) === endpoint) s.urls[id] = url;
        else {
          delete s.urls[id];
          delete s.detect[id];
        }
      }
      s.saveError = null;
    });
  };

  /** Manual addresses are saved as typed and invalidate even an in-flight probe. */
  const setEndpoint = (id: string, protocol: Protocol, text: string) =>
    setState((s) => {
      const p = find(s.draft, id);
      if (!p) return;
      if (text.trim()) p.endpoints[protocol] = text.trim();
      else delete p.endpoints[protocol];
      if (p.protocol === protocol) delete s.urls[id];
      delete s.detect[id];
      s.saveError = null;
    });

  const setPrefs = (id: string, model: string, change: (prefs: ModelPrefs) => ModelPrefs) =>
    editModel(id, model, (m) => {
      m.prefs = change({ ...m.prefs });
    });

  const addModel = (id: string, model: string) => {
    const provider = find(state.draft, id);
    if (!provider) return false;
    if (provider.models.some((m) => m.id === model)) {
      toast(msg("options_model_exists", model));
      return false;
    }
    edit(id, (p) => {
      p.models.unshift(newModel(model, "manual"));
    });
    setState((s) => {
      s.filter = "on";
    });
    return true;
  };

  const addHeader = (id: string) =>
    edit(id, (p) => {
      p.headers.push({ name: "", value: "" });
    });

  /** Applies at once, never through the save bar. */
  const choose = async (ref: ModelRef | null) => {
    const ok = await updateChoice((c) => ({ ...c, selected: ref }));
    if (!ok) toast(msg("options_choice_failed"));
    await store.refreshChoice();
  };

  const setEffort = async (provider: string, model: string, effort: Effort | null) => {
    const key = effortKey(provider, model);
    const ok = await updateChoice((c) => {
      const next = Object.fromEntries(Object.entries(c.effort).filter(([k]) => k !== key));
      return { ...c, effort: effort ? { ...next, [key]: effort } : next };
    });
    if (!ok) toast(msg("options_choice_failed"));
    await store.refreshChoice();
  };

  const problemText = (problem: NonNullable<ReturnType<typeof saveProblem>>) => {
    const name =
      find(state.draft, problem.provider)?.name.trim() || msg("options_unnamed_provider");
    switch (problem.kind) {
      case "name":
      case "endpoint":
        return msg("options_save_needs");
      case "header":
        return msg("options_save_bad_header", problem.header || "?", name);
      case "extra-body":
        return msg("options_save_bad_extra", problem.model);
    }
  };

  /** Save: origins are requested first, in the click, then the list is written as a whole. */
  const save = async (use?: { ref: ModelRef; result: ModelStatus }) => {
    const next = normalize(plain(state.draft));
    const problem = saveProblem(next);
    if (problem) {
      setState((s) => {
        s.saveError = problemText(problem);
      });
      return false;
    }
    const parsed = providerSettingsSchema.safeParse(next);
    if (!parsed.success) {
      setState((s) => {
        s.saveError = msg("options_save_invalid");
      });
      return false;
    }
    const access = requestOrigins(next.providers.flatMap((p) => providerOrigins(p)));
    if (use && !(await access)) {
      toast(msg("options_access_denied", next.providers.flatMap(providerOrigins).join(", ")));
      return false;
    }
    store.markSaved(next);
    try {
      await saveProviders(next);
    } catch {
      store.markSaved(plain(state.saved));
      setState((s) => {
        s.saveError = msg("options_save_failed");
      });
      return false;
    }
    store.adoptSaved(next, false);
    setState((s) => {
      s.saveError = null;
      s.external = false;
    });
    const [chosen] = await Promise.all([
      updateChoice((c) => cleanChoice(use ? { ...c, selected: use.ref } : c, next)),
      updateStatus((st) =>
        cleanStatus(
          use ? withEntry(st, use.ref.provider, "models", use.ref.model, use.result) : st,
          next,
        ),
      ).catch(() => undefined),
    ]);
    await Promise.all([store.refreshChoice(), store.refreshStatus(), access]);
    if (use && !chosen) {
      toast(msg("options_choice_failed"));
      return false;
    }
    toast(msg("options_saved"));
    return true;
  };

  const discard = () => {
    const saved = plain(state.saved);
    setState((s) => {
      s.draft = saved;
      s.urls = {};
      s.detect = {};
      s.saveError = null;
      s.external = false;
      s.drawer = null;
      if (!saved.providers.some((p) => p.id === s.selected)) {
        s.selected = saved.providers[0]?.id ?? null;
        s.view = "list";
      }
    });
  };

  return {
    find,
    edit,
    editModel,
    select,
    addProvider,
    deleteProvider,
    setUrl,
    urlOf,
    endpointFor,
    selectProtocol,
    setEndpoint,
    setPrefs,
    addModel,
    addHeader,
    choose,
    setEffort,
    save,
    discard,
  };
}

export type Drafts = ReturnType<typeof createDrafts>;
