// The options page's state: the saved provider list, the draft the user edits,
// model-choice and provider-status as stored, and what only this page shows
// (detection lanes, running tests, "new" marks). Nothing here polls: storage
// changes arrive through storage.onChanged, permission changes through
// permissions.onAdded / onRemoved.
import {
  CHOICE_KEY,
  EMPTY_CHOICE,
  EMPTY_SETTINGS,
  type ModelChoice,
  PROVIDERS_KEY,
  type Protocol,
  type ProviderSettings,
  type ProviderStatus,
  STATUS_KEY,
} from "@sidesloth/llm";
import { createMemo, createStore, snapshot } from "solid-js";
import { browser } from "wxt/browser";
import { loadModelFacts } from "../platform/model-facts";
import {
  hasOrigin,
  loadChoice,
  loadProviders,
  loadStatus,
  watchModels,
} from "../platform/settings";

export type Lane = {
  protocol: Protocol;
  endpoint: string;
  state: "run" | "ok" | "bad";
  ms?: number;
  error?: string;
  network?: boolean;
};
export type Detection = {
  running: boolean;
  lanes: Lane[];
  /** The model the lanes were probed with, when one model was used for all. */
  model: string | null;
  suggested?: Protocol;
};
export type Filter = "on" | "all" | "new";

export type OptionsState = {
  read: "loading" | "ok" | "unreadable";
  saved: ProviderSettings;
  draft: ProviderSettings;
  choice: ModelChoice;
  status: ProviderStatus;
  /** providers changed in another tab while this one had unsaved changes. */
  external: boolean;
  selected: string | null;
  /** Narrow windows show the list or one provider. */
  view: "list" | "detail";
  /** The one URL field's text per provider, while it differs from the saved endpoint. */
  urls: Record<string, string>;
  probe: Record<string, string>;
  detect: Record<string, Detection>;
  /** Per provider: "k:<key id>" and "m:<model id>" being tested. */
  running: Record<string, Record<string, true>>;
  fetching: Record<string, true>;
  diff: Record<string, { added: number; dropped: number }>;
  /** Model ids the last fetch added, marked "new" until the page closes. */
  fresh: Record<string, string[]>;
  filter: Filter;
  query: string;
  drawer: { provider: string; model: string } | null;
  saveError: string | null;
  /** Origins of the selected provider that are not granted yet. */
  missing: string[];
  toast: string;
};

/** JSON with sorted keys: storage may hand back objects in another key order. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** A plain, independent copy of a store value (or of a plain value). */
export const plain = <T>(value: T): T => structuredClone(snapshot(value)) as T;

const TOAST_MS = 2200;

export function createOptionsState() {
  const [state, setState] = createStore<OptionsState>({
    read: "loading",
    saved: EMPTY_SETTINGS,
    draft: EMPTY_SETTINGS,
    choice: EMPTY_CHOICE,
    status: {},
    external: false,
    selected: null,
    view: "list",
    urls: {},
    probe: {},
    detect: {},
    running: {},
    fetching: {},
    diff: {},
    fresh: {},
    filter: "on",
    query: "",
    drawer: null,
    saveError: null,
    missing: [],
    toast: "",
  });
  const dirty = createMemo(() => stable(state.draft) !== stable(state.saved));
  /** What was last read from or written to storage, kept as a plain value. */
  let savedText = stable(EMPTY_SETTINGS);
  let closed = false;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let grantRun = 0;

  const toast = (text: string) => {
    if (toastTimer) clearTimeout(toastTimer);
    setState((s) => {
      s.toast = text;
    });
    toastTimer = setTimeout(() => {
      if (!closed)
        setState((s) => {
          s.toast = "";
        });
    }, TOAST_MS);
  };

  /** Replace what was saved; the draft follows unless it has unsaved edits. */
  const adoptSaved = (settings: ProviderSettings, keepDraft: boolean) => {
    savedText = stable(settings);
    setState((s) => {
      s.saved = structuredClone(settings);
      if (keepDraft) {
        s.external = true;
        return;
      }
      s.draft = structuredClone(settings);
      s.urls = {};
      s.detect = {};
      s.external = false;
      if (!s.selected || !settings.providers.some((p) => p.id === s.selected))
        s.selected = settings.providers[0]?.id ?? null;
    });
  };

  const refreshChoice = async () => {
    const read = await loadChoice();
    if (closed || read.status !== "ok") return;
    setState((s) => {
      s.choice = read.value;
    });
  };
  const refreshStatus = async () => {
    const status = await loadStatus();
    if (closed) return;
    setState((s) => {
      s.status = status;
    });
  };

  const load = async () => {
    await loadModelFacts();
    const read = await loadProviders();
    if (closed) return;
    if (read.status !== "ok") {
      setState((s) => {
        s.read = "unreadable";
      });
      return;
    }
    adoptSaved(read.value, false);
    setState((s) => {
      s.read = "ok";
    });
    await Promise.all([refreshChoice(), refreshStatus()]);
  };

  const providersChanged = async () => {
    const read = await loadProviders();
    if (closed || read.status !== "ok") return;
    const text = stable(read.value);
    if (text === savedText) return;
    if (state.read !== "ok") {
      adoptSaved(read.value, false);
      setState((s) => {
        s.read = "ok";
      });
      return;
    }
    adoptSaved(read.value, dirty());
  };

  /** Which origins of the selected provider are not granted; re-checked on every change. */
  const checkGrants = async (origins: readonly string[]) => {
    grantRun += 1;
    const run = grantRun;
    const results = await Promise.all(
      origins.map(async (origin) => {
        try {
          return (await hasOrigin(origin)) ? null : origin;
        } catch {
          return origin;
        }
      }),
    );
    if (closed || run !== grantRun) return;
    setState((s) => {
      s.missing = results.filter((o): o is string => o !== null);
    });
  };

  const storageChanged = (keys: string[]) => {
    if (keys.includes(PROVIDERS_KEY)) void providersChanged();
    if (keys.includes(CHOICE_KEY)) void refreshChoice();
    if (keys.includes(STATUS_KEY)) void refreshStatus();
  };

  /** Starts listening; returns the cleanup. */
  const start = (onPermissions: () => void) => {
    const stopWatch = watchModels(storageChanged);
    const events = [browser.permissions?.onAdded, browser.permissions?.onRemoved];
    const listening: typeof events = [];
    for (const event of events) {
      try {
        event?.addListener(onPermissions);
        listening.push(event);
      } catch {
        // Not every environment exposes permission events; grants are re-checked on clicks.
      }
    }
    void load();
    return () => {
      closed = true;
      if (toastTimer) clearTimeout(toastTimer);
      stopWatch();
      for (const event of listening) event?.removeListener(onPermissions);
    };
  };

  return {
    state,
    setState,
    dirty,
    toast,
    adoptSaved,
    refreshChoice,
    refreshStatus,
    checkGrants,
    start,
    isClosed: () => closed,
    /** For writes made by this page: the storage echo is then not an external change. */
    markSaved: (settings: ProviderSettings) => {
      savedText = stable(settings);
    },
  };
}

export type OptionsStore = ReturnType<typeof createOptionsState>;
