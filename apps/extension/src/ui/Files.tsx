// Attached files: those of the message being written, those of sent messages,
// and the large view of an image.
import type { Attachment } from "@sidesloth/core";
import { type Component, createSignal, For, onSettled, Show } from "solid-js";
import type { Chat } from "../chat/chat";
import type { FileNote } from "../chat/files";
import { Icon } from "./Icon";
import { type MessageKey, msg } from "./i18n";

export type Viewed = { name: string; url: string };
export type OnDocument = (id: string, action?: "attach" | "supplement") => void;

const noteText: Record<FileNote["problem"], MessageKey> = {
  type: "files_type",
  size: "files_size",
  "text-full": "files_text_full",
  empty: "files_empty",
  unreadable: "files_unreadable",
  count: "files_count",
};

const sizeOf = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const FileCard: Component<{ file: Attachment; gone?: boolean; onDocument?: OnDocument }> = (
  props,
) => (
  <span class="file-card" title={props.file.name}>
    <span class="file-type">
      {(/\.([^.]+)$/.exec(props.file.name)?.[1] ?? props.file.kind).slice(0, 4).toUpperCase()}
    </span>
    <span class="grid min-w-0">
      <Show when={props.file.markdownId} fallback={<span class="truncate">{props.file.name}</span>}>
        {(id) => (
          <button
            type="button"
            data-document-open
            class="truncate text-start text-link underline underline-offset-2"
            title={msg("files_view", props.file.name)}
            onClick={() => props.onDocument?.(id())}
          >
            {props.file.name}
          </button>
        )}
      </Show>
      <span class="truncate text-[0.6875rem] text-muted">
        <Show when={!props.gone} fallback={msg("files_gone")}>
          {sizeOf(props.file.bytes)}
          <Show when={props.file.kept}>
            {(kept) => <span class="text-warn"> {msg("files_part", String(kept()))}</span>}
          </Show>
        </Show>
      </span>
    </span>
  </span>
);

const Thumb: Component<{ name: string; url: string; onView: (image: Viewed) => void }> = (
  props,
) => (
  <button
    type="button"
    data-view
    class="file-thumb"
    title={msg("files_view", props.name)}
    aria-label={msg("files_view", props.name)}
    onClick={() => props.onView({ name: props.name, url: props.url })}
  >
    <img src={props.url} alt="" />
  </button>
);

export const DraftFiles: Component<{
  chat: Chat;
  /** Those the chosen model cannot read. */
  blocked: readonly string[];
  onView: (image: Viewed) => void;
  onDocument?: OnDocument;
}> = (props) => {
  const state = () => props.chat.state;
  return (
    <Show when={state().files.length || state().addingFiles}>
      <ul class="-mt-1 flex items-center gap-1.5 overflow-x-auto pt-1.5 pr-1.5 pb-0.5">
        <For each={state().files} keyed={(file) => file.id}>
          {(file) => (
            <li
              data-file={file().kind}
              class={["relative shrink-0", { "file-blocked": props.blocked.includes(file().id) }]}
            >
              <Show
                when={file().url}
                fallback={<FileCard file={file()} onDocument={props.onDocument} />}
              >
                {(url) => <Thumb name={file().name} url={url()} onView={props.onView} />}
              </Show>
              <button
                type="button"
                data-remove-file
                class="file-remove"
                aria-label={msg("files_remove", file().name)}
                disabled={state().sending}
                onClick={() => props.chat.removeFiles([file().id])}
              >
                <Icon name="close" size={11} />
              </button>
            </li>
          )}
        </For>
        <Show when={state().addingFiles}>
          <li class="px-2 text-xs text-muted" role="status">
            {msg("files_adding")}
          </li>
        </Show>
      </ul>
    </Show>
  );
};

export const FileNotes: Component<{ chat: Chat }> = (props) => (
  <For each={props.chat.state.fileNotes}>
    {(note) => (
      <p
        role="alert"
        data-file-note={note.problem}
        class="mx-1 mt-1.5 text-xs wrap-anywhere text-warn"
      >
        {msg(noteText[note.problem], note.name)}
      </p>
    )}
  </For>
);

/** A file in the conversation: its content is read from storage when it is shown. */
export const SentFile: Component<{
  file: Attachment;
  chat: Chat;
  onView: (image: Viewed) => void;
  onDocument?: OnDocument;
}> = (props) => {
  const [url, setUrl] = createSignal<string | null>(null);
  const [gone, setGone] = createSignal(false);
  onSettled(() => {
    // A document link opens the original, not the (possibly truncated) upload.
    if (props.file.markdownId) return;
    const { id, kind } = props.file;
    let closed = false;
    let loaded: string | undefined;
    void props.chat
      .file(id)
      .then((blob) => {
        if (closed) return;
        if (!blob) setGone(true);
        else if (kind === "image") {
          loaded = URL.createObjectURL(blob);
          setUrl(loaded);
        }
      })
      .catch(() => undefined);
    return () => {
      closed = true;
      if (loaded) URL.revokeObjectURL(loaded);
    };
  });
  return (
    <span data-sent-file={props.file.kind} class="sent-file">
      <Show
        when={url()}
        fallback={<FileCard file={props.file} gone={gone()} onDocument={props.onDocument} />}
      >
        {(url) => <Thumb name={props.file.name} url={url()} onView={props.onView} />}
      </Show>
    </span>
  );
};

export const ImageView: Component<{ image: Viewed; onClose: () => void }> = (props) => {
  let close!: HTMLButtonElement;
  onSettled(() => {
    close.focus();
  });
  return (
    <div
      role="dialog"
      aria-modal="true"
      data-image-view
      aria-label={props.image.name}
      class="absolute inset-0 z-30 grid grid-rows-[auto_minmax(0,1fr)] bg-surface"
    >
      <div class="flex items-center gap-2 border-b border-divider py-2 pr-2 pl-3.5 text-[0.8125rem]">
        <span class="flex-1 truncate">{props.image.name}</span>
        <button
          ref={close}
          type="button"
          class="icon-btn"
          aria-label={msg("settings_close")}
          onClick={() => props.onClose()}
        >
          <Icon name="close" />
        </button>
      </div>
      <div class="grid min-h-0 place-items-center bg-raised p-3.5">
        <img
          src={props.image.url}
          alt={props.image.name}
          class="max-h-full max-w-full border border-divider object-contain"
        />
      </div>
    </div>
  );
};

/** Takes files dragged anywhere onto the panel. */
export const DropZone: Component<{ onFiles: (files: File[]) => void }> = (props) => {
  const [over, setOver] = createSignal(false);
  onSettled(() => {
    let depth = 0;
    const listeners: Record<string, (event: DragEvent) => void> = {
      dragenter: () => {
        depth++;
        setOver(true);
      },
      dragleave: () => {
        depth = Math.max(0, depth - 1);
        if (!depth) setOver(false);
      },
      dragover: () => undefined,
      drop: (event) => {
        depth = 0;
        setOver(false);
        props.onFiles([...(event.dataTransfer?.files ?? [])]);
      },
    };
    const handle = (event: Event) => {
      const drag = event as DragEvent;
      if (!drag.dataTransfer?.types.includes("Files")) return;
      // Without this the browser would open the file in place of the panel.
      drag.preventDefault();
      listeners[drag.type]?.(drag);
    };
    for (const type of Object.keys(listeners)) document.addEventListener(type, handle);
    return () => {
      for (const type of Object.keys(listeners)) document.removeEventListener(type, handle);
    };
  });
  return (
    <Show when={over()}>
      <div
        data-drop
        class="pointer-events-none absolute inset-2 z-40 grid place-content-center justify-items-center gap-1 rounded-xl border-[1.5px] border-dashed border-focus bg-surface/95"
      >
        <b>{msg("files_drop")}</b>
        <span class="text-xs text-muted">{msg("files_drop_hint")}</span>
      </div>
    </Show>
  );
};
