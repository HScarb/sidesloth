import type { Chunk } from "@sidesloth/perception";
import { type Component, For, Show } from "solid-js";
import { msg } from "./i18n";

type Entry = { chunk: Chunk; title: string; depth: number };

/** One entry per chunk that opens a section; clicking it highlights the section on the page. */
export const PageOutline: Component<{
  chunks: readonly Chunk[];
  onPick: (chunk: Chunk) => void;
}> = (props) => {
  const entries = (): Entry[] =>
    props.chunks
      .filter((chunk) => chunk.text.startsWith("#") && chunk.headings.length > 0)
      .map((chunk) => ({
        chunk,
        title: chunk.headings.at(-1) ?? "",
        depth: chunk.headings.length,
      }));

  return (
    <Show when={entries().length > 0}>
      <nav aria-label={msg("outline_title")} class="grid gap-1">
        <h3 class="font-medium">{msg("outline_title")}</h3>
        <ol class="max-h-72 overflow-y-auto" data-outline>
          <For each={entries()}>
            {(entry) => (
              <li
                class="[content-visibility:auto] [contain-intrinsic-size:auto_2rem]"
                style={{ "padding-inline-start": `${(entry.depth - 1) * 0.75}rem` }}
              >
                <button
                  type="button"
                  class="w-full truncate rounded px-2 py-1 text-start text-link hover:bg-citation hover:text-on-citation focus-visible:bg-citation focus-visible:text-on-citation"
                  onClick={() => props.onPick(entry.chunk)}
                >
                  {entry.title}
                </button>
              </li>
            )}
          </For>
        </ol>
      </nav>
    </Show>
  );
};
