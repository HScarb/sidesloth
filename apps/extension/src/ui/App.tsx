import type { Chunk } from "@sidesloth/perception";
import {
  type Component,
  createSignal,
  lazy,
  Match,
  onCleanup,
  onMount,
  Show,
  Suspense,
  Switch,
} from "solid-js";
import {
  type Access,
  createChromePageAccess,
  type HighlightOutcome,
  type ReadFailure,
  type Snapshot,
  type TargetTab,
} from "../platform/page-access";
import { type MessageKey, msg } from "./i18n";
import { PageOutline } from "./PageOutline";

type DocState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "ready"; snapshot: Snapshot }
  | { status: "failed"; reason: Exclude<ReadFailure, "cancelled" | "no-access"> };

const SettingsView = lazy(() => import("./SettingsView"));

const highlightText: Record<Exclude<HighlightOutcome, "shown">, MessageKey> = {
  "not-found": "highlight_not_found",
  ambiguous: "highlight_ambiguous",
  gone: "highlight_gone",
};

const failureText = (reason: Extract<DocState, { status: "failed" }>["reason"]) =>
  msg(
    reason === "empty" ? "read_empty" : reason === "navigated" ? "read_navigated" : "read_failed",
  );

export const App: Component = () => {
  const page = createChromePageAccess();
  const [target, setTarget] = createSignal<TargetTab | null>(null);
  const [access, setAccess] = createSignal<Access | "checking">("checking");
  const [doc, setDoc] = createSignal<DocState>({ status: "idle" });
  const [view, setView] = createSignal<"page" | "settings">("page");
  const [located, setLocated] = createSignal<Exclude<HighlightOutcome, "shown"> | null>(null);
  const canGrant = () => Boolean(target()?.url);
  const failed = () => {
    const state = doc();
    return state.status === "failed" ? state : null;
  };
  const ready = () => {
    const state = doc();
    return state.status === "ready" ? state.snapshot : null;
  };
  const needsAccess = () => access() === "needs-grant" || access() === "denied";
  const statusText = () => {
    const status = access();
    return msg(status === "needs-grant" ? "needs_grant" : status);
  };
  let run = 0;
  let readRun = 0;
  let reading: AbortController | null = null;

  const stopReading = () => {
    readRun++;
    reading?.abort();
    reading = null;
    setLocated(null);
  };

  async function pick(chunk: Chunk) {
    const tab = page.current();
    const snapshot = ready();
    if (!tab || !snapshot) return;
    const current = readRun;
    setLocated(null);
    const result = await page.highlight(tab, snapshot.documentId, chunk.anchor);
    if (current === readRun) setLocated(result === "shown" ? null : result);
  }

  async function check(tab: TargetTab | null, request = false) {
    const current = ++run;
    const previous = target();
    // Title and load-status updates refresh the target too; only a different
    // tab or URL makes the last snapshot stale.
    if (tab?.tabId !== previous?.tabId || tab?.url !== previous?.url) {
      stopReading();
      setDoc({ status: "idle" });
    }
    setTarget(tab);
    setAccess(tab ? "checking" : "needs-grant");
    if (!tab) return;
    const result = await (request ? page.requestAccess(tab) : page.access(tab));
    if (current === run && tab === page.current()) setAccess(result);
  }

  async function read() {
    const tab = page.current();
    if (!tab) return;
    stopReading();
    const current = readRun;
    const controller = new AbortController();
    reading = controller;
    setDoc({ status: "reading" });
    const outcome = await page.read(tab, controller.signal);
    if (current !== readRun) return;
    reading = null;
    if (outcome.ok) {
      setDoc({ status: "ready", snapshot: outcome.snapshot });
    } else if (outcome.reason === "no-access") {
      setDoc({ status: "idle" });
      setAccess("needs-grant");
    } else if (outcome.reason !== "cancelled") {
      setDoc({ status: "failed", reason: outcome.reason });
    }
  }

  onMount(() => {
    performance.mark("sidesloth:input-ready");
    const unsubscribe = page.onTargetChange(check);
    onCleanup(() => {
      run++;
      stopReading();
      unsubscribe();
    });
  });

  return (
    <div class="flex min-h-dvh flex-col gap-5 p-4">
      <header class="flex items-center justify-between">
        <h1 class="text-lg font-semibold tracking-tight text-teal-800 dark:text-teal-300">
          {msg("app_name")}
        </h1>
        <button
          type="button"
          data-toggle-settings
          class="rounded-lg px-2 py-1 text-sm text-teal-900 hover:bg-teal-50 dark:text-teal-200 dark:hover:bg-teal-950"
          onClick={() => setView(view() === "page" ? "settings" : "page")}
        >
          {view() === "page" ? msg("settings_open") : msg("settings_close")}
        </button>
      </header>
      <Show when={view() === "settings"}>
        <Suspense>
          <SettingsView />
        </Suspense>
      </Show>
      <section class="grid gap-2 text-sm" aria-live="polite" hidden={view() !== "page"}>
        <h2 class="line-clamp-2 font-medium wrap-anywhere">
          {target()?.title || msg("current_tab")}
        </h2>
        <Show when={target()?.url}>{(url) => <p class="truncate text-stone-500">{url()}</p>}</Show>
        <p data-access={access()}>{statusText()}</p>
        <Show when={needsAccess()}>
          <Show when={canGrant()} fallback={<p>{msg("click_toolbar")}</p>}>
            <button
              type="button"
              data-grant
              class="justify-self-start rounded-lg bg-teal-800 px-3 py-2 text-white hover:bg-teal-700"
              onClick={() => check(page.current(), true)}
            >
              {msg("grant_site")}
            </button>
          </Show>
        </Show>
        <Show when={access() === "granted"}>
          <div class="grid gap-2" data-doc={doc().status}>
            <Switch>
              <Match when={doc().status === "reading"}>
                <p>{msg("reading")}</p>
              </Match>
              <Match when={doc().status === "idle"}>
                <button
                  type="button"
                  class="justify-self-start rounded-lg border border-teal-800 px-3 py-2 text-teal-900 hover:bg-teal-50 dark:text-teal-200 dark:hover:bg-teal-950"
                  onClick={read}
                >
                  {msg("read_page")}
                </button>
              </Match>
              <Match when={failed()}>{(state) => <p>{failureText(state().reason)}</p>}</Match>
              <Match when={ready()}>
                {(snapshot) => (
                  <>
                    <p>{msg("read_done", String(snapshot().doc.chunks.length))}</p>
                    <Show when={snapshot().doc.truncated}>
                      <p>{msg("read_truncated")}</p>
                    </Show>
                    <PageOutline chunks={snapshot().doc.chunks} onPick={pick} />
                    <Show when={located()}>
                      {(outcome) => <p data-located={outcome()}>{msg(highlightText[outcome()])}</p>}
                    </Show>
                  </>
                )}
              </Match>
            </Switch>
          </div>
        </Show>
      </section>
      <label class="mt-auto grid gap-2 text-sm font-medium">
        {msg("question_label")}
        <textarea
          rows={3}
          class="resize-none rounded-xl border border-stone-400 p-3 font-normal outline-teal-600"
        />
      </label>
    </div>
  );
};
