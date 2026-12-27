import { type Component, createSignal, For, onSettled, Show } from "solid-js";
import type { MarkdownDocument } from "../../markdown/document";
import { Icon } from "../Icon";
import { msg } from "../i18n";

export type PanelKind = "outline" | "digest" | "supplement";
const limit = 12;
const pageSize = 16;

export const Panel: Component<{
  kind: PanelKind;
  file: MarkdownDocument;
  recipient?: string;
  close: () => void;
  jump: (i: number) => void;
  confirm: (ids: string[]) => void;
}> = (props) => {
  let dialog!: HTMLDialogElement;
  let first!: HTMLButtonElement;
  const digest = () => props.kind === "digest";
  const title = () =>
    msg(props.kind === "outline" ? "md_reader_outline" : `md_reader_ask_${props.kind}`);
  const [selected, setSelected] = createSignal(
    () => new Set(digest() ? props.file.sections.slice(0, limit).map((s) => s.id) : []),
  );
  const [start, setStart] = createSignal(0);
  const total = () => props.file.sections.length;
  const rows = () => props.file.sections.slice(start(), start() + pageSize);
  const RangePicker = () => (
    <Show when={total() > pageSize}>
      <select
        aria-label={msg("md_reader_outline")}
        class="w-full rounded-md bg-raised p-1.5"
        onChange={(event) => setStart(Number(event.currentTarget.value))}
      >
        <For each={Array.from({ length: Math.ceil(total() / pageSize) }, (_, i) => i * pageSize)}>
          {(from) => (
            <option value={from}>
              {from + 1}–{Math.min(from + pageSize, total())} / {total()}
            </option>
          )}
        </For>
      </select>
    </Show>
  );
  const toggle = (id: string) =>
    setSelected((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else if (next.size < limit) next.add(id);
      return next;
    });
  const confirm = () => {
    if (!props.recipient || (digest() && !selected().size)) return;
    props.confirm(props.file.sections.filter((s) => selected().has(s.id)).map((s) => s.id));
  };
  onSettled(() => {
    const trigger = document.activeElement;
    dialog.showModal();
    first.focus();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  });
  return (
    <dialog
      ref={dialog}
      aria-label={title()}
      onCancel={() => props.close()}
      onPointerDown={(event) => {
        if (event.target === dialog) props.close();
      }}
      class={[
        "page-pop fixed overflow-auto overscroll-contain bg-surface text-ink shadow-lg",
        props.kind === "outline"
          ? "inset-auto top-12 right-3 max-h-[65dvh] w-72 max-w-[calc(100%-1.5rem)] rounded-xl border border-divider backdrop:bg-transparent"
          : "inset-auto inset-x-0 bottom-0 max-h-[95dvh] w-full max-w-full rounded-t-2xl backdrop:bg-ink/20",
      ]}
    >
      <Show
        when={props.kind !== "outline"}
        fallback={
          <nav aria-label={title()} class="p-1.5">
            <button ref={first} type="button" class="menu-item" onClick={() => props.jump(-1)}>
              <Icon name="send" />
              {msg("md_reader_top")}
            </button>
            <RangePicker />
            <For each={rows()}>
              {(section, i) => (
                <button
                  type="button"
                  class="menu-item wrap-anywhere"
                  onClick={() => props.jump(start() + i())}
                >
                  <span class="min-w-5 text-xs text-muted">{start() + i() + 1}</span>
                  {section.title}
                </button>
              )}
            </For>
          </nav>
        }
      >
        <div class="grid grid-cols-1 gap-3 p-4 wrap-anywhere">
          <div class="flex items-center justify-between">
            <h2 class="text-base font-semibold">
              {title()}{" "}
              <Show when={digest()}>
                <span class="text-xs font-normal text-muted">
                  {selected().size} / {Math.min(limit, total())}
                </span>
              </Show>
            </h2>
            <button
              ref={first}
              type="button"
              aria-label={msg("md_reader_cancel")}
              class="icon-btn"
              onClick={() => props.close()}
            >
              <Icon name="close" />
            </button>
          </div>
          <p class="text-muted">{props.file.ref.name}</p>
          <Show when={digest()}>
            <RangePicker />
            <div class="max-h-[38dvh] overflow-auto overscroll-contain">
              <For each={rows()}>
                {(section, i) => (
                  <label class="menu-item">
                    <span class="min-w-5 text-xs text-muted">{start() + i() + 1}</span>
                    <input
                      type="checkbox"
                      class="shrink-0 accent-action"
                      value={section.id}
                      checked={selected().has(section.id)}
                      disabled={selected().size >= limit && !selected().has(section.id)}
                      onChange={() => toggle(section.id)}
                    />
                    {section.title}
                  </label>
                )}
              </For>
            </div>
          </Show>
          <div class="grid gap-1 rounded-lg bg-raised p-3">
            <Show
              when={props.recipient}
              fallback={<strong class="text-warn">{msg("md_reader_no_model")}</strong>}
            >
              <p>
                {msg("md_reader_recipient")} <strong>{props.recipient}</strong>
              </p>
            </Show>
            <p class="text-muted">
              {msg(digest() ? "md_reader_digest_scope" : "md_reader_supplement_scope")}
            </p>
          </div>
          <div class="flex gap-2">
            <button type="button" class="btn-secondary" onClick={() => props.close()}>
              {msg("md_reader_cancel")}
            </button>
            <button
              type="button"
              class="btn-primary flex-1"
              data-document-confirm
              disabled={!props.recipient || (digest() && !selected().size)}
              onClick={confirm}
            >
              {msg(digest() ? "md_reader_generate" : "md_reader_start")}
            </button>
          </div>
        </div>
      </Show>
    </dialog>
  );
};
