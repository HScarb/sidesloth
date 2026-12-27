// Lazy-loaded: renders model Markdown as Solid elements, never innerHTML.
// Blocks and inline nodes render by position (<For keyed={false}>), so as an answer
// streams in only the changed tail updates. Only http(s) links are
// clickable; cite: links become citation buttons only for numbers this
// answer registered.
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Switch,
} from "solid-js";
import { type Block, type Inline, type ListItem, parseMarkdown } from "./markdown-parse";

type Ctx = {
  cite: (label: number) => void;
  known: (label: number) => boolean;
  other?: (label: number) => boolean;
  title?: (label: number) => string;
  text?: (label: number) => string;
};

const safeHref = (href: string) => {
  try {
    const { protocol } = new URL(href);
    return protocol === "https:" || protocol === "http:" ? href : null;
  } catch {
    return null;
  }
};

const plain = (nodes: readonly Inline[]): string =>
  nodes.map((n) => ("text" in n ? n.text : plain(n.children))).join("");

const Inlines: Component<{ nodes: readonly Inline[]; ctx: Ctx }> = (props) => (
  <For each={props.nodes} keyed={false}>
    {(node) => <InlineView node={node()} ctx={props.ctx} />}
  </For>
);

const Link: Component<{ href: string; nodes: readonly Inline[]; ctx: Ctx }> = (props) => {
  const label = () => {
    const match = /^cite:(\d+)$/.exec(props.href);
    return match ? Number(match[1]) : null;
  };
  return (
    <Switch fallback={<span>{plain(props.nodes)}</span>}>
      <Match when={label() !== null && props.ctx.known(label() ?? 0)}>
        <button
          type="button"
          data-cite={label()}
          title={props.ctx.title?.(label() ?? 0)}
          aria-label={props.ctx.title?.(label() ?? 0)}
          class={[
            "mx-px min-w-[18px] rounded-[5px] px-1 align-super text-[0.6875rem] leading-[1.4] font-semibold text-on-citation hover:bg-citation-hover",
            props.ctx.other?.(label() ?? 0)
              ? "inset-ring-1 inset-ring-action-border"
              : "bg-citation",
          ]}
          onClick={() => props.ctx.cite(label() ?? 0)}
        >
          {props.ctx.text?.(label() ?? 0) ?? label()}
        </button>
      </Match>
      <Match when={label() === null && safeHref(props.href)}>
        {(url) => (
          <a
            href={url()}
            target="_blank"
            rel="noopener noreferrer"
            class="text-link underline decoration-underline underline-offset-2 hover:decoration-2"
          >
            <Inlines nodes={props.nodes} ctx={props.ctx} />
          </a>
        )}
      </Match>
    </Switch>
  );
};

const InlineView: Component<{ node: Inline; ctx: Ctx }> = (props) => (
  <Switch>
    <Match when={props.node.type === "text" && props.node}>{(n) => <>{n().text}</>}</Match>
    <Match when={props.node.type === "code" && props.node}>
      {(n) => <code class="rounded bg-raised px-1">{n().text}</code>}
    </Match>
    <Match when={props.node.type === "strong" && props.node}>
      {(n) => (
        <strong>
          <Inlines nodes={n().children} ctx={props.ctx} />
        </strong>
      )}
    </Match>
    <Match when={props.node.type === "em" && props.node}>
      {(n) => (
        <em>
          <Inlines nodes={n().children} ctx={props.ctx} />
        </em>
      )}
    </Match>
    <Match when={props.node.type === "link" && props.node}>
      {(n) => <Link href={n().href} nodes={n().children} ctx={props.ctx} />}
    </Match>
  </Switch>
);

const Blocks: Component<{ blocks: readonly Block[]; ctx: Ctx }> = (props) => (
  <For each={props.blocks} keyed={false}>
    {(block) => <BlockView block={block()} ctx={props.ctx} />}
  </For>
);

const Items: Component<{ items: readonly ListItem[]; ctx: Ctx }> = (props) => (
  <For each={props.items} keyed={false}>
    {(item) => (
      <li>
        <Inlines nodes={item().inline} ctx={props.ctx} />
        <Blocks blocks={item().children} ctx={props.ctx} />
      </li>
    )}
  </For>
);

const Row: Component<{ cells: readonly Inline[][]; ctx: Ctx; head?: boolean }> = (props) => (
  <tr>
    <For each={props.cells} keyed={false}>
      {(cell) => (
        <td
          class={["border border-divider px-1 align-top", { "font-medium": Boolean(props.head) }]}
        >
          <Inlines nodes={cell()} ctx={props.ctx} />
        </td>
      )}
    </For>
  </tr>
);

const BlockView: Component<{ block: Block; ctx: Ctx }> = (props) => (
  <Switch>
    <Match when={props.block.type === "paragraph" && props.block}>
      {(b) => (
        <p class="md-paragraph my-2">
          <Inlines nodes={b().inline} ctx={props.ctx} />
        </p>
      )}
    </Match>
    <Match when={props.block.type === "heading" && props.block}>
      {(b) => (
        <p class="mt-3 mb-1 font-semibold">
          <Inlines nodes={b().inline} ctx={props.ctx} />
        </p>
      )}
    </Match>
    <Match when={props.block.type === "list" && props.block}>
      {(b) => (
        <Switch>
          <Match when={b().ordered}>
            <ol class="my-2 list-decimal ps-5">
              <Items items={b().items} ctx={props.ctx} />
            </ol>
          </Match>
          <Match when={!b().ordered}>
            <ul class="my-2 list-disc ps-5">
              <Items items={b().items} ctx={props.ctx} />
            </ul>
          </Match>
        </Switch>
      )}
    </Match>
    <Match when={props.block.type === "code" && props.block}>
      {(b) => (
        <pre class="my-2 overflow-x-auto rounded bg-raised p-2 text-xs">
          <code>{b().text}</code>
        </pre>
      )}
    </Match>
    <Match when={props.block.type === "quote" && props.block}>
      {(b) => (
        <blockquote class="my-2 border-s-2 border-divider ps-3">
          <Blocks blocks={b().children} ctx={props.ctx} />
        </blockquote>
      )}
    </Match>
    <Match when={props.block.type === "table" && props.block}>
      {(b) => (
        <div class="my-2 overflow-x-auto">
          <table class="text-xs">
            <thead>
              <Row cells={b().header} ctx={props.ctx} head />
            </thead>
            <tbody>
              <For each={b().rows} keyed={false}>
                {(row) => <Row cells={row()} ctx={props.ctx} />}
              </For>
            </tbody>
          </table>
        </div>
      )}
    </Match>
    <Match when={props.block.type === "rule"}>
      <hr class="my-2 border-divider" />
    </Match>
  </Switch>
);

/** Top-level blocks added per frame, so a long restored answer never blocks the panel. */
const BLOCKS_PER_FRAME = 12;

/**
 * Renders an answer; the parse runs once per text change, which is at most
 * once a frame. Blocks appear in slices across frames: a streaming answer is
 * unaffected (it grows by a few blocks a frame), a long saved one fills in
 * over a few frames instead of one long task.
 */
const Markdown: Component<{ text: string; ctx: Ctx }> = (props) => {
  const blocks = createMemo(() => parseMarkdown(props.text));
  const [shown, setShown] = createSignal(BLOCKS_PER_FRAME);
  // Re-runs after every slice and parse; while blocks are left one frame is
  // pending, and the cleanup cancels it when the answer closes.
  createEffect(
    () => blocks().length - shown(),
    (left) => {
      if (left <= 0) return;
      const frame = requestAnimationFrame(() => setShown((n) => n + BLOCKS_PER_FRAME));
      return () => cancelAnimationFrame(frame);
    },
  );
  return <Blocks blocks={blocks().slice(0, shown())} ctx={props.ctx} />;
};

export default Markdown;
