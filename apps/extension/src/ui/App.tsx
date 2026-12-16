import { type Component, createSignal, onCleanup, onMount, Show } from "solid-js";
import {
  type Access,
  createChromePageAccess,
  supportsSiteGrant,
  type TargetTab,
} from "../platform/page-access";
import { msg } from "./i18n";

export const App: Component = () => {
  const page = createChromePageAccess();
  const [target, setTarget] = createSignal<TargetTab | null>(null);
  const [access, setAccess] = createSignal<Access | "checking">("checking");
  const canGrant = () => target()?.url && supportsSiteGrant();
  const needsAccess = () => access() === "needs-grant" || access() === "denied";
  const statusText = () => {
    const status = access();
    return msg(status === "needs-grant" ? "needs_grant" : status);
  };
  let run = 0;

  async function check(tab: TargetTab | null, request = false) {
    const current = ++run;
    setTarget(tab);
    setAccess(tab ? "checking" : "needs-grant");
    if (!tab) return;
    const result = await (request ? page.requestAccess(tab) : page.access(tab));
    if (current === run && tab === page.current()) setAccess(result);
  }

  onMount(() => {
    performance.mark("sidesloth:input-ready");
    const unsubscribe = page.onTargetChange(check);
    onCleanup(() => {
      run++;
      unsubscribe();
    });
  });

  return (
    <div class="flex min-h-dvh flex-col gap-5 p-4">
      <h1 class="text-lg font-semibold tracking-tight text-teal-800 dark:text-teal-300">
        {msg("app_name")}
      </h1>
      <section class="grid gap-2 text-sm" aria-live="polite">
        <h2 class="line-clamp-2 font-medium wrap-anywhere">
          {target()?.title || msg("current_tab")}
        </h2>
        <Show when={target()?.url}>{(url) => <p class="truncate text-stone-500">{url()}</p>}</Show>
        <p data-access={access()}>{statusText()}</p>
        <Show when={needsAccess()}>
          <Show when={canGrant()} fallback={<p>{msg("click_toolbar")}</p>}>
            <button
              type="button"
              class="justify-self-start rounded-lg bg-teal-800 px-3 py-2 text-white hover:bg-teal-700"
              onClick={() => check(page.current(), true)}
            >
              {msg("grant_site")}
            </button>
          </Show>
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
