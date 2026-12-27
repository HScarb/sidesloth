// Turns the summary's Markdown into DOM nodes. Everything becomes text or one
// of a few fixed elements; only time links act, other links stay words.
import { clock, splitChapters } from "@sidesloth/core/video";
import { msg } from "../ui/i18n";
import { type Block, type Inline, type ListItem, parseMarkdown } from "../ui/markdown-parse";

type Child = Node | string;
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const secondsOf = (inline: Inline | undefined) => {
  const match = inline?.type === "link" ? /^time:(\d+)$/.exec(inline.href) : null;
  return match ? Number(match[1]) : undefined;
};

function timeButton(seconds: number) {
  const label = clock(seconds);
  return el(
    "button",
    {
      type: "button",
      class: "time",
      "data-seek": String(seconds),
      title: msg("video_seek", label),
    },
    label,
  );
}

function inlineNodes(inline: readonly Inline[]): Child[] {
  return inline.map((part) => {
    if (part.type === "text") return part.text;
    if (part.type === "code") return el("code", {}, part.text);
    const seconds = secondsOf(part);
    if (seconds !== undefined) return timeButton(seconds);
    return el(part.type === "link" ? "span" : part.type, {}, ...inlineNodes(part.children));
  });
}

const listItem = (item: ListItem) =>
  el("li", {}, ...inlineNodes(item.inline), ...item.children.map(blockNode));

function blockNode(block: Block): HTMLElement {
  switch (block.type) {
    case "heading":
      return el("h3", {}, ...inlineNodes(block.inline));
    case "paragraph":
      return el("p", {}, ...inlineNodes(block.inline));
    case "code":
      return el("pre", {}, block.text);
    case "list":
      return el(block.ordered ? "ol" : "ul", {}, ...block.items.map(listItem));
    case "quote":
      return el("blockquote", {}, ...block.children.map(blockNode));
    case "table":
      return el(
        "div",
        {},
        ...[block.header, ...block.rows].map((row) =>
          el("p", {}, ...row.flatMap((cell) => [...inlineNodes(cell), " "])),
        ),
      );
    case "rule":
      return el("hr");
  }
}

/** A chapter title or point: its time comes last in the text and stands in front here. */
function timedRow(inline: readonly Inline[], tag: "h3" | "p", children: readonly Block[] = []) {
  const at = inline.findIndex((part) => secondsOf(part) !== undefined);
  const seconds = secondsOf(inline[at]);
  const body = el(tag, {}, ...inlineNodes(inline.filter((_, i) => i !== at)));
  const row = el("div", { class: tag === "h3" ? "item chap" : "item" });
  if (seconds === undefined) row.append(el("span"), body);
  else {
    row.dataset.t = String(seconds);
    row.append(timeButton(seconds), body);
  }
  return [row, ...children.map(blockNode)];
}

/** One group of nodes for each top-level block, with a key that changes when the block does. */
function groups(text: string, isTimed: boolean) {
  return parseMarkdown(text).map((block) => ({
    key: JSON.stringify(block),
    nodes: () => {
      if (isTimed && block.type === "heading") return timedRow(block.inline, "h3");
      if (isTimed && block.type === "list")
        return block.items.flatMap((item) => timedRow(item.inline, "p", item.children));
      return [blockNode(block)];
    },
  }));
}

/** Keeps the blocks that did not change, so a growing answer only touches its end. */
export function createTextView(root: HTMLElement, isTimed: boolean) {
  let shown: { key: string; nodes: HTMLElement[] }[] = [];
  return (text: string, ask?: (chapterIndex: number) => void) => {
    // Bind the index to the button itself, never to a page-editable DOM attribute.
    if (ask && text) {
      shown = splitChapters(text).map(({ text, start }, index) => {
        const nodes = groups(text, true).flatMap((group) => group.nodes());
        if (start !== undefined) {
          const button = el("button", { type: "button", class: "btn" }, msg("video_ask_chapter"));
          button.addEventListener("click", (event) => {
            if (event.isTrusted) ask(index);
          });
          nodes[0]?.append(button);
        }
        return { key: "", nodes };
      });
      root.replaceChildren(...shown.flatMap((group) => group.nodes));
      return;
    }
    const next = groups(text, isTimed);
    const same = next.findIndex((group, i) => group.key !== shown[i]?.key);
    const keep = same < 0 ? next.length : same;
    for (const old of shown.slice(keep)) for (const node of old.nodes) node.remove();
    const added = next.slice(keep).map(({ key, nodes }) => ({ key, nodes: nodes() }));
    root.append(...added.flatMap((group) => group.nodes));
    shown = [...shown.slice(0, keep), ...added];
  };
}

/** What Copy puts on the clipboard: times as plain text. */
export const plainText = (text: string) => text.replace(/\[([\d:]+)\]\(time:\d+\)/g, "$1");
