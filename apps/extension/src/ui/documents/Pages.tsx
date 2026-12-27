import type { Source } from "@sidesloth/core";
import { type Component, createSignal, For, onSettled, Show } from "solid-js";
import { documentHeader, type MarkdownDocument } from "../../markdown/document";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import Markdown from "../markdown";

// Only the saved anchors are citations. Never follow a cite: link from the page or model.
const ctx = { known: () => false, cite: () => {} };

/** Keep loadDocument's blank lines in the preceding slice so each jump lands on the heading. */
function sourceParts(file: MarkdownDocument) {
  let start = documentHeader(file).length + 2;
  const parts = [file.markdown.slice(0, start)];
  for (const { text } of file.sections) {
    const end = start + text.length + 2;
    parts.push(file.markdown.slice(start, end));
    start = end;
  }
  return parts;
}

export const SourceView: Component<{ file: MarkdownDocument }> = (props) => (
  <pre class="text-[0.84375rem] leading-relaxed whitespace-pre-wrap wrap-anywhere [tab-size:2]">
    <For each={sourceParts(props.file)} keyed={false}>
      {(part, index) => <span data-part={index - 1}>{part()}</span>}
    </For>
  </pre>
);

export const Preview: Component<{
  file: MarkdownDocument;
  canRead: boolean;
  onCite: (source: Source) => void;
}> = (props) => {
  let article!: HTMLElement;
  // Keep jump targets for the whole outline, but parse only nearby chapters. The browser
  // remembers the rendered height of skipped sections so scrolling back remains stable.
  const [visible, setVisible] = createSignal(new Set([0, 1, 2]));
  onSettled(() => {
    if (props.file.sections.length <= 3) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible((old) => {
          const next = new Set(old);
          for (const entry of entries) {
            const i = Number(entry.target.getAttribute("data-part"));
            if (entry.isIntersecting) next.add(i);
            else next.delete(i);
          }
          return next;
        });
      },
      { root: article.parentElement, rootMargin: "600px" },
    );
    for (const target of article.querySelectorAll("[data-part]")) observer.observe(target);
    return () => observer.disconnect();
  });
  return (
    <article
      ref={article}
      class="text-[0.9375rem] leading-[1.82] wrap-anywhere [&_blockquote]:text-muted [&_td]:p-1.5"
    >
      <header class="text-[0.8125rem] text-muted [&>p:first-child]:mt-0 [&>p:first-child]:text-[1.375rem] [&>p:first-child]:leading-snug [&>p:first-child]:text-ink">
        <Markdown text={documentHeader(props.file)} ctx={ctx} />
      </header>
      <For each={props.file.sections}>
        {(section, i) => (
          <section
            data-part={i()}
            class="mt-5 flow-root scroll-mt-3 [content-visibility:auto] [contain-intrinsic-size:auto_12rem] [&>p.font-semibold]:mt-0 [&>p.font-semibold]:text-[1.0625rem]"
          >
            <Show when={visible().has(i())} fallback={<div class="h-48" />}>
              <button
                type="button"
                data-document-locate
                class="icon-btn float-end ms-2 text-muted disabled:opacity-40"
                title={msg("md_reader_locate", section.title)}
                aria-label={msg("md_reader_locate", section.title)}
                disabled={!props.canRead}
                onClick={() =>
                  props.onCite({
                    ...props.file.page,
                    documentId: props.file.documentId,
                    snapshotId: props.file.snapshotId,
                    label: i() + 1,
                    chunkId: section.id,
                    anchor: section.anchor,
                    excerpt:
                      props.file.ref.kind === "digest"
                        ? section.anchor.start
                        : section.text.slice(0, 200),
                  })
                }
              >
                <Show when={props.file.ref.kind === "digest"} fallback={<Icon name="crop" />}>
                  <span class="rounded bg-citation px-1.5 text-xs text-on-citation">{i() + 1}</span>
                </Show>
              </button>
              <Markdown text={section.text} ctx={ctx} />
            </Show>
          </section>
        )}
      </For>
    </article>
  );
};
