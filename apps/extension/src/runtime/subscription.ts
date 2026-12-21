import type { ChatMessage } from "@sidesloth/core";
import type { Change, ChatEvent, Progress } from "../platform/protocol";

type Listener = (event: ChatEvent) => void;

// A snapshot always represents the last published sequence. In-flight text
// belongs to the next patch, including for listeners attaching mid-batch.
export function subscription(initial: ChatMessage, runId: string) {
  const listeners = new Set<Listener>();
  let published = initial;
  let latest = initial;
  let sequence = 0;
  let progress: Progress | null = null;
  let pending: Progress | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    timer = undefined;
    const changes: Change[] = [];
    for (const [index, part] of latest.parts.entries()) {
      const old = published.parts[index];
      if (old === part) continue;
      if (
        (part.type === "text" || part.type === "reasoning") &&
        old?.type === part.type &&
        old.state === part.state &&
        part.text.startsWith(old.text)
      ) {
        if (old.text !== part.text)
          changes.push({ type: "text", index, text: part.text.slice(old.text.length) });
      } else {
        changes.push({ type: "part", index, part });
      }
    }
    if (published.parts.length > latest.parts.length)
      changes.push({ type: "truncate", length: latest.parts.length });
    if (published.metadata !== latest.metadata)
      changes.push({ type: "metadata", metadata: latest.metadata });
    if (pending) {
      progress = pending;
      changes.push({ type: "progress", progress });
      pending = undefined;
    }
    published = latest;
    if (!changes.length) return;
    sequence++;
    for (const post of listeners) post({ type: "patch", runId, seq: sequence, changes });
  }

  return {
    attach(post: Listener) {
      listeners.add(post);
      post({ type: "snapshot", answer: published, seq: sequence, progress });
      return () => listeners.delete(post);
    },
    update(answer: ChatMessage, next?: Progress) {
      latest = answer;
      if (next) pending = next;
      timer ??= setTimeout(flush, 50);
    },
    finish(answer: ChatMessage) {
      clearTimeout(timer);
      latest = answer;
      flush();
    },
    close() {
      clearTimeout(timer);
      for (const post of listeners) post({ type: "end" });
      listeners.clear();
    },
  };
}
