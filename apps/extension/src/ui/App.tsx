import { type Component, onMount } from "solid-js";
import { msg } from "./i18n";

export const App: Component = () => {
  onMount(() => performance.mark("sidesloth:input-ready"));

  return (
    <div class="flex min-h-dvh flex-col gap-5 p-4">
      <h1 class="text-lg font-semibold tracking-tight text-teal-800 dark:text-teal-300">
        {msg("app_name")}
      </h1>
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
