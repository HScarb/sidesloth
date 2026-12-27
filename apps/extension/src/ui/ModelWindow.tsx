import type { JSX } from "@solidjs/web";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import { msg } from "./i18n";
import type { ModelEntry } from "./model-list";

export type WindowControls = { reveal(index: number, focus: boolean): void };

/** CSS determines both heights, including changes to the user's text size and compact rows. */
export const ModelWindow: Component<{
  entries: readonly ModelEntry[];
  filter: string;
  picker?: boolean;
  controls?: (controls: WindowControls) => void;
  render: (entry: ModelEntry, index: number) => JSX.Element;
}> = (props) => {
  let view!: HTMLDivElement;
  let measure!: HTMLSpanElement;
  const [size, setSize] = createSignal(
    { row: 76, label: 28 },
    {
      equals: (a, b) => a.row === b.row && a.label === b.label,
    },
  );
  const [scroll, setScroll] = createSignal(0);
  const layout = createMemo(() => {
    const { row, label } = size();
    let total = 0;
    const items = props.entries.map((entry, index, all) => {
      const heading = all[index - 1]?.maker !== entry.maker;
      const top = total;
      total += row + (heading ? label : 0);
      return { entry, heading, index, top, bottom: total };
    });
    return { items, total };
  });
  const visible = createMemo(() => {
    const { items } = layout();
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((items[mid]?.bottom ?? 0) <= scroll()) lo = mid + 1;
      else hi = mid;
    }
    // At most eight rows fit the CSS viewport; leave four more at either edge.
    const first = Math.max(0, Math.min(lo - 4, items.length - 16));
    return items.slice(first, first + 16);
  });
  const move = (top: number) => {
    view.scrollTop = top;
    setScroll(view.scrollTop);
  };
  createEffect(
    () => props.filter,
    () => {
      move(0);
    },
  );
  onSettled(() => {
    const resize = () => {
      const { width, height } = measure.getBoundingClientRect();
      if (width && height) setSize({ row: height, label: width });
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(measure);
    // The first reveal uses measured sizes, including the larger text preference.
    onSettled(() =>
      props.controls?.({
        reveal(index, focus) {
          const item = layout().items[index];
          if (!item) return;
          if (item.top < view.scrollTop) move(item.top);
          else if (item.bottom > view.scrollTop + view.clientHeight)
            move(item.bottom - view.clientHeight);
          if (focus)
            onSettled(() => view.querySelector<HTMLElement>(`[data-index="${index}"]`)?.focus());
        },
      }),
    );
    return () => observer.disconnect();
  });

  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the scrollport has a dynamic, named listbox or region role.
    <div
      class="model-window"
      ref={view}
      onScroll={() => setScroll(view.scrollTop)}
      role={props.picker ? "listbox" : "region"}
      data-model-list={props.picker ? undefined : ""}
      aria-label={msg("menu_label")}
    >
      <span class="model-measure" aria-hidden="true" ref={measure} />
      <div style={{ height: `${layout().total}px`, "padding-top": `${visible()[0]?.top ?? 0}px` }}>
        <For each={visible()}>
          {(item) => (
            <>
              <Show when={item.heading}>
                <div class="maker-label" aria-hidden={props.picker ? "true" : undefined}>
                  {item.entry.maker || msg("model_other")}
                </div>
              </Show>
              {props.render(item.entry, item.index)}
            </>
          )}
        </For>
      </div>
    </div>
  );
};
