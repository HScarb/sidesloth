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
  type Protocol,
  type Provider,
  providerOrigins,
  providerSettingsSchema,
} from "@sidesloth/llm";
import { requestOrigins, saveProviders, updateChoice, updateStatus } from "../platform/settings";
import { msg } from "../ui/i18n";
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

  /** "Fill in each protocol's address": saved as typed. */
  const setEndpoint = (id: string, protocol: Protocol, text: string) =>
    edit(id, (p) => {
      const endpoints = { ...p.endpoints };
      if (text.trim()) endpoints[protocol] = text.trim();
      else delete endpoints[protocol];
      p.endpoints = endpoints;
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
  const save = async () => {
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
      s.urls = {};
      s.saveError = null;
      s.external = false;
    });
    await Promise.all([
      updateChoice((c) => cleanChoice(c, next)),
      updateStatus((st) => cleanStatus(st, next)).catch(() => undefined),
    ]);
    await Promise.all([store.refreshChoice(), store.refreshStatus(), access]);
    toast(msg("options_saved"));
    return true;
  };

  const discard = () => {
    const saved = plain(state.saved);
    setState((s) => {
      s.draft = saved;
      s.urls = {};
      s.detect = {};
      s.manual = {};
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
