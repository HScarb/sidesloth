import type { JSX } from "@solidjs/web";
import { type Component, createSignal, For, onSettled, Show } from "solid-js";

const Marker: Component<{ reveal: () => void }> = (props) => {
  let marker!: HTMLDivElement;
  onSettled(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        props.reveal();
      },
      { rootMargin: "240px" },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  });
  return <div aria-hidden="true" ref={marker} />;
};

// A form may have thousands of entries and a JSON array can be much larger. Read
// the next slice only when its marker scrolls into view, without a pager or polling.
function read<T>(iterator: Iterator<T>, previous: T[]) {
  const items = previous.slice();
  for (let i = 0; i < 80; i++) {
    const item = iterator.next();
    if (item.done) return { items, next: undefined };
    items.push(item.value);
  }
  return { items, next: () => read(iterator, items) };
}

export function DetailList<T>(props: { each: Iterable<T>; children: (item: T) => JSX.Element }) {
  const [visible, setVisible] = createSignal(() => read(props.each[Symbol.iterator](), []));
  return (
    <>
      <For each={visible().items}>{(item) => props.children(item)}</For>
      <Show when={visible().next} keyed>
        {(next) => <Marker reveal={() => setVisible(next())} />}
      </Show>
    </>
  );
}
