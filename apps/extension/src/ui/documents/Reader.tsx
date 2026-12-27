import type { Source } from "@sidesloth/core";
import { type Component, createSignal, onSettled, Show } from "solid-js";
import type { MarkdownDocument } from "../../markdown/document";
import { Icon } from "../Icon";
import { msg } from "../i18n";
import { Preview, SourceView } from "./Pages";
import { Panel, type PanelKind } from "./Panel";

type ReaderProps = {
  file: MarkdownDocument;
  onClose: () => void;
  onAttach: (file: MarkdownDocument) => void;
  onCite: (source: Source) => void;
  onExtract: () => void;
  onOpen: (id: string) => void;
  onProcess: (kind: "supplement" | "digest", sections?: string[]) => void;
  recipient?: string;
  recipientId?: string;
  supplement?: boolean;
  busy: boolean;
  canRead: boolean;
};

function download(file: MarkdownDocument) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([file.markdown], { type: "text/markdown;charset=utf-8" }),
  );
  link.href = url;
  link.download = file.ref.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const Page: Component<ReaderProps> = (props) => {
  let back!: HTMLButtonElement;
  let scroll!: HTMLElement;
  const ref = () => props.file.ref;
  const digest = () => ref().kind === "digest";
  const available = () =>
    props.canRead && !digest() && ref().partial !== "login" && ref().partial !== "truncated";
  const method = () =>
    msg(ref().partial && !digest() ? "md_reader_partial" : `md_reader_${ref().kind}`);
  const [raw, setRaw] = createSignal(false);
  const [copied, setCopied] = createSignal<boolean>();
  // A change of model, source or task invalidates the pending approval, including its checkboxes.
  const [panel, setPanel] = createSignal(() => ({
    recipient: props.recipient,
    recipientId: props.recipientId,
    canRead: props.canRead,
    busy: props.busy,
    kind: null as PanelKind | null,
  }));
  const open = (kind: PanelKind | null) => setPanel((p) => ({ ...p, kind }));
  const Supplement = () => (
    <button
      type="button"
      data-document-supplement
      class="btn-secondary mt-2 flex items-center gap-1"
      disabled={props.busy}
      onClick={() => open("supplement")}
    >
      <Icon name="agent" />
      {msg("md_reader_ask_supplement")}
    </button>
  );
  const confirm = (ids: string[]) => {
    const { kind, recipient } = panel();
    if (
      props.busy ||
      !recipient ||
      recipient !== props.recipient ||
      panel().recipientId !== props.recipientId
    )
      return;
    open(null);
    if (kind === "digest" && ids.length) props.onProcess("digest", ids);
    if (kind === "supplement" && available()) props.onProcess("supplement");
  };
  const jump = (index: number) => {
    open(null);
    onSettled(() => {
      scroll.focus({ preventScroll: true });
      if (index < 0) scroll.scrollTop = 0;
      else scroll.querySelector(`[data-part="${index}"]`)?.scrollIntoView({ block: "start" });
    });
  };
  const display = (source: boolean) => {
    const ratio = scroll.scrollTop / Math.max(1, scroll.scrollHeight - scroll.clientHeight);
    setRaw(source);
    onSettled(() => {
      scroll.scrollTop = ratio * (scroll.scrollHeight - scroll.clientHeight);
    });
  };
  let attempt = 0;
  const copy = async () => {
    const id = ++attempt;
    try {
      await navigator.clipboard.writeText(props.file.markdown);
      if (attempt === id) setCopied(true);
    } catch {
      if (attempt === id) setCopied(false);
    }
  };
  onSettled(() => {
    const trigger = document.activeElement;
    back.focus();
    if (props.supplement && !props.busy && available()) open("supplement");
    return () => {
      attempt++;
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  });
  return (
    <section
      role="dialog"
      aria-label={msg("md_reader_title")}
      data-document-reader
      class="history-sheet flex h-full flex-col overflow-auto bg-surface text-[0.8125rem] text-ink"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (panel().kind) open(null);
        else props.onClose();
      }}
    >
      <header class="shrink-0 border-b border-divider px-3 pt-2 pb-3">
        <div class="flex items-center gap-1">
          <button
            type="button"
            ref={back}
            class="icon-btn"
            data-document-close
            title={msg("md_reader_close")}
            aria-label={msg("md_reader_close")}
            onClick={() => props.onClose()}
          >
            <Icon name="back" size={18} />
          </button>
          <h1 class="truncate text-[0.9375rem] font-semibold">{msg("md_reader_title")}</h1>
          <button
            type="button"
            data-document-outline
            class="btn-ghost ms-auto flex shrink-0 items-center gap-1 text-muted"
            aria-expanded={panel().kind === "outline" ? "true" : "false"}
            onClick={() => open("outline")}
          >
            <Icon name="list" />
            {msg("md_reader_outline")}
          </button>
          <button
            type="button"
            class="icon-btn text-muted disabled:opacity-50"
            data-document-extract
            title={msg("md_reader_extract_again")}
            aria-label={msg("md_reader_extract_again")}
            disabled={props.busy || !props.canRead}
            onClick={() => props.onExtract()}
          >
            <Icon name="refresh" />
          </button>
        </div>
        <div class="mt-2 flex flex-wrap items-center justify-between gap-1">
          <div class="flex gap-0.5 rounded-lg bg-raised p-0.5 text-muted [&>button]:rounded-md [&>button]:px-2.5 [&>button]:py-1 [&>button[aria-pressed=true]]:bg-surface [&>button[aria-pressed=true]]:text-ink [&>button[aria-pressed=true]]:shadow-xs">
            <button
              type="button"
              aria-pressed={raw() ? "false" : "true"}
              onClick={() => display(false)}
            >
              {msg("md_reader_preview")}
            </button>
            <button
              type="button"
              data-document-raw
              aria-pressed={raw() ? "true" : "false"}
              onClick={() => display(true)}
            >
              {msg("md_reader_raw")}
            </button>
          </div>
          <Show when={!digest()}>
            <button
              type="button"
              data-document-digest
              class="btn-ghost flex items-center gap-1"
              disabled={props.busy || !props.file.sections.length}
              onClick={() => open("digest")}
            >
              <Icon name="agent" />
              {msg("md_reader_ask_digest")}
            </button>
          </Show>
          <Show when={ref().parentId}>
            {(id) => (
              <button
                type="button"
                data-document-previous
                class="btn-ghost flex items-center"
                onClick={() => props.onOpen(id())}
              >
                <Icon name="back" />
                {msg(digest() ? "md_reader_original" : "md_reader_previous")}
              </button>
            )}
          </Show>
        </div>
      </header>
      <Show when={ref().partial || !props.canRead}>
        <aside
          class="max-h-[28dvh] shrink-0 overflow-auto border-b border-divider bg-raised px-4 py-2 text-muted"
          role="status"
        >
          <Show when={!props.canRead}>
            <p>{msg("md_reader_stale")}</p>
          </Show>
          <Show when={ref().partial}>
            {(why) => <p class="text-warn">{msg(`md_reader_${why()}`)}</p>}
          </Show>
          <Show when={available()}>
            <Supplement />
          </Show>
        </aside>
      </Show>
      <section
        ref={scroll}
        aria-label={props.file.ref.name}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: source text needs keyboard scrolling even without any links.
        tabindex="0"
        class="min-h-16 flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-9 focus-visible:-outline-offset-2 sm:px-6"
      >
        <Show
          when={raw()}
          fallback={<Preview file={props.file} canRead={props.canRead} onCite={props.onCite} />}
        >
          <SourceView file={props.file} />
        </Show>
        <Show when={available() && !ref().partial}>
          <Supplement />
        </Show>
      </section>
      <footer class="shrink-0 border-t border-divider px-3 pt-1.5 pb-3">
        <div class="mb-1.5 flex flex-wrap items-center justify-between gap-1">
          <span class="text-xs text-muted">
            {msg("md_reader_info", method(), String(ref().chars))}
          </span>
          <button
            type="button"
            class="btn-ghost flex items-center gap-1"
            data-document-attach
            onClick={() => props.onAttach(props.file)}
          >
            <Icon name="plus" />
            {msg("md_reader_attach")}
          </button>
        </div>
        <Show when={copied() === false}>
          <p role="status" class="mb-1 text-error">
            {msg("md_reader_copy_failed")}
          </p>
        </Show>
        <div class="flex gap-2">
          <button
            type="button"
            class="btn-secondary flex flex-1 items-center justify-center gap-1"
            data-document-copy
            onClick={copy}
            aria-live="polite"
          >
            <Icon name={copied() ? "check" : "copy"} size={14} />
            {msg(copied() ? "md_reader_copied" : "md_reader_copy")}
          </button>
          <button
            type="button"
            class="btn-primary flex-1"
            data-document-export
            title={ref().name}
            onClick={() => download(props.file)}
          >
            {msg("md_reader_export")}
          </button>
        </div>
      </footer>
      <Show when={panel().kind} keyed>
        {(kind) => (
          <Panel
            kind={kind}
            file={props.file}
            recipient={panel().recipient}
            close={() => open(null)}
            jump={jump}
            confirm={confirm}
          />
        )}
      </Show>
    </section>
  );
};

const Reader: Component<ReaderProps> = (props) => (
  <Show when={props.file} keyed>
    {(file) => <Page {...props} file={file} />}
  </Show>
);

export default Reader;
