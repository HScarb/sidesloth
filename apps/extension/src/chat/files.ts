// The files of the message being written. Like the draft, they are gone with
// the panel; only sending stores them.
import type { Attachment } from "@sidesloth/core";
import { MAX_FILE_BYTES, MAX_FILE_TOKENS, MAX_FILES } from "@sidesloth/core/budget";
import type { FileProblem, Prepared, Room } from "./prepare-file";
import type { ChatState } from "./types";

/** url shows an image; other kinds have none. */
export type DraftFile = Attachment & { url: string | null };
export type FileNote = { name: string; problem: FileProblem | "count" };
type Item = DraftFile & { blob: Blob; tokens: number };
type Prepare = (room: Room) => Promise<Prepared | FileProblem>;

/** More would push the input off a small panel. */
const MAX_NOTES = 3;

export function createFiles(update: (fields: Partial<ChatState>) => void) {
  let items: Item[] = [];
  let lifetime = new AbortController();
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;

  function show(next: Item[], fields: Partial<ChatState> = {}) {
    items = next;
    update({ files: items.map(({ blob: _, tokens: __, ...file }) => file), ...fields });
  }

  function drop(ids: readonly string[], fields?: Partial<ChatState>) {
    for (const { id, url } of items) if (url && ids.includes(id)) URL.revokeObjectURL(url);
    show(
      items.filter(({ id }) => !ids.includes(id)),
      fields,
    );
  }

  const room = (): Room => ({
    bytes: items.reduce((left, f) => left - (f.kind === "text" ? 0 : f.bytes), MAX_FILE_BYTES),
    tokens: items.reduce((left, { tokens }) => left - tokens, MAX_FILE_TOKENS),
  });

  /** One after another: each needs to know what room the ones before it left. */
  function add(sources: readonly { name: string; prepare: Prepare; markdownId?: string }[]) {
    if (!sources.length) return queue;
    const { signal } = lifetime;
    const notes: FileNote[] = [];
    pending++;
    update({ addingFiles: true, fileNotes: [] });
    const task = queue.then(async () => {
      for (const { name, prepare, markdownId } of sources) {
        if (signal.aborted) return;
        // A previous click may still have been preparing the same version when this was queued.
        if (markdownId && items.some((item) => item.markdownId === markdownId)) continue;
        if (items.length >= MAX_FILES) {
          notes.push({ name, problem: "count" });
          break;
        }
        const result = await prepare(room()).catch(() => "unreadable" as const);
        if (signal.aborted) return;
        if (typeof result === "string") {
          notes.push({ name, problem: result });
          continue;
        }
        const { file, blob, tokens } = result;
        const url = file.kind === "image" ? URL.createObjectURL(blob) : null;
        show([
          ...items,
          {
            ...file,
            ...(markdownId && { markdownId }),
            id: crypto.randomUUID(),
            url,
            blob,
            tokens,
          },
        ]);
      }
    });
    queue = task.finally(() => {
      if (signal.aborted) return;
      pending--;
      update({ addingFiles: pending > 0, fileNotes: notes.slice(0, MAX_NOTES) });
    });
    return queue;
  }

  return {
    busy: () => pending > 0,
    list: (): readonly Item[] => items,
    /** Move, rather than copy, object URL ownership while asking about a video. */
    park() {
      const held = items;
      items = [];
      return {
        restore: () => show(held),
        discard() {
          for (const { url } of held) if (url) URL.revokeObjectURL(url);
        },
      };
    },
    add,
    remove: (ids: readonly string[]) => drop(ids, { fileNotes: [] }),
    /** Also discards what is still being prepared. */
    clear() {
      lifetime.abort();
      lifetime = new AbortController();
      pending = 0;
      drop(
        items.map(({ id }) => id),
        { addingFiles: false, fileNotes: [] },
      );
    },
  };
}
