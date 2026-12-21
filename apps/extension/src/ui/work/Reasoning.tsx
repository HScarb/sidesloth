// Modified from ZCode components/ai-elements/reasoning.tsx, mentions/components/scrollMask.ts
// and ToolCallBlocks/QueuedSummaryContent.tsx (Apache-2.0).
// The reasoning component derives from vercel/ai-elements (Apache-2.0), modified.
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  type ParentComponent,
  Show,
} from "solid-js";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import { duration, enqueue, playback, preview } from "./work";

export function createRolling<Item extends { key: number }>(
  read: () => Item,
  element: () => HTMLElement,
) {
  const [shown, setShown] = createSignal<Item>();
  let current: Item | undefined;
  let pending: Item[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let animation: Animation | undefined;
  function promote(item: Item) {
    current = item;
    setShown(() => item);
    animation = element().animate(
      [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
      {
        duration: 300,
        easing: "cubic-bezier(0.4,0,0.2,1)",
      },
    );
    const due = performance.now() + 800;
    timer = setTimeout(() => {
      timer = undefined;
      pending = playback(pending, performance.now() - due);
      const next = pending.shift();
      if (next) promote(next);
    }, 800);
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    animation?.cancel();
    pending = [];
  }
  createEffect(read, (item) => {
    if (
      !current ||
      current.key === item.key ||
      !element().animate ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      if (current?.key !== item.key) reset();
      current = item;
      setShown(() => item);
    } else if (timer !== undefined) pending = enqueue(pending, item);
    else promote(item);
  });
  onSettled(() => reset);
  return () => shown() ?? read();
}

export const Arrow: Component = () => (
  <span class="shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-aria-expanded:rotate-90 group-aria-expanded:opacity-100">
    <Icon name="right" size={14} />
  </span>
);

export const Following: ParentComponent<{ grouped?: boolean; steps?: boolean }> = (props) => {
  let viewport!: HTMLDivElement;
  let content!: HTMLDivElement;
  let follow = true;
  function mask() {
    const top = viewport.scrollTop > 1;
    const bottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1;
    viewport.style.maskImage =
      top || bottom
        ? `linear-gradient(${top ? "transparent, black 16px" : "black"}, ${bottom ? "black calc(100% - 16px), transparent" : "black"})`
        : "";
  }
  onSettled(() => {
    const observer = new ResizeObserver(() => {
      if (follow) viewport.scrollTop = viewport.scrollHeight;
      mask();
    });
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  });
  return (
    <div
      ref={viewport}
      class={[
        "overflow-auto",
        props.steps ? "max-h-[28rem]" : "max-h-60 whitespace-pre-wrap text-muted",
        { "ml-2 border-l border-divider pl-4": !props.grouped },
      ]}
      onScroll={() => {
        follow = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4;
        mask();
      }}
    >
      <div ref={content}>{props.children}</div>
    </div>
  );
};

export const ToolText: Component<{ text: string }> = (props) => {
  const slices = createMemo(() => props.text.match(/.{640,960}[\n。！？ ]|.{1,960}/gsu) ?? []);
  const [shown, setShown] = createSignal(1);
  createEffect(
    () => slices().length - shown(),
    (remaining) => {
      if (remaining <= 0) return;
      const frame = requestAnimationFrame(() => setShown((count) => count + 1));
      return () => cancelAnimationFrame(frame);
    },
  );
  return (
    <For each={slices().slice(0, shown())} keyed={false}>
      {(slice) => (
        <div class="[content-visibility:auto] [contain-intrinsic-size:auto_24rem]">{slice()}</div>
      )}
    </For>
  );
};

export const Preview: Component<{ text: string }> = (props) => {
  let line!: HTMLSpanElement;
  const summary = createRolling(
    () => preview(props.text),
    () => line,
  );
  const scroll = () => {
    line.scrollLeft = line.scrollWidth;
    line.style.maskImage =
      line.scrollWidth > line.clientWidth
        ? "linear-gradient(90deg, transparent, black 16px, black calc(100% - 16px), transparent)"
        : "";
  };
  createEffect(() => summary().text, scroll);
  onSettled(() => {
    const observer = new ResizeObserver(scroll);
    observer.observe(line);
    return () => observer.disconnect();
  });
  return (
    <span class="min-w-0 overflow-hidden">
      <span ref={line} class="block overflow-hidden whitespace-nowrap">
        {summary().text}
      </span>
    </span>
  );
};

export const Reasoning: Component<{
  text: string;
  active: boolean;
  grouped?: boolean;
  ms?: number;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const [elapsed, setElapsed] = createSignal(0);
  const start = Date.now();
  createEffect(
    () => props.active && open(),
    (ticking) => {
      if (!ticking) return;
      const tick = () => setElapsed(Date.now() - start);
      tick();
      const timer = setInterval(tick, 1000);
      return () => clearInterval(timer);
    },
  );
  const time = () => {
    const ms = props.active ? elapsed() : props.ms;
    return ms === undefined
      ? msg("thought_few")
      : msg("thought_duration", duration(Math.ceil(ms / 1000) * 1000));
  };
  return (
    <div class="min-w-0 text-[13px]">
      <button
        type="button"
        data-thought
        class="work-row group"
        aria-expanded={open() ? "true" : "false"}
        onClick={() => setOpen(!open())}
      >
        <Show when={!props.grouped}>
          <Icon name="thought" size={15} />
        </Show>
        <span class={["shrink-0", { shimmer: props.active }]}>
          {msg(props.active ? "work_thinking" : "work_thought")}
        </span>
        <Show when={props.active && !open()} fallback={<span>{time()}</span>}>
          <Preview text={props.text} />
        </Show>
        <Arrow />
      </button>
      <Show when={open()}>
        <Following grouped={props.grouped}>
          <ToolText text={props.text} />
        </Following>
      </Show>
    </div>
  );
};
