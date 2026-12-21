// One object the options page's components share: state, draft edits,
// network actions and the "Conversations and data" command.
import { createContext, createEffect, onSettled } from "solid-js";
import { replySchema, sendMessage } from "../platform/protocol";
import { createDrafts } from "./drafts";
import { createProbes } from "./probes";
import { createOptionsState } from "./state";

/** Deletes every conversation through the background's clear command. */
export async function clearChats(): Promise<boolean> {
  try {
    const reply = replySchema.parse(await sendMessage("chat", { type: "clear" }));
    return reply.ok;
  } catch {
    return false;
  }
}

/** Call in a component body: listening starts once the page has settled. */
export function createOptions() {
  const store = createOptionsState();
  const drafts = createDrafts(store);
  const probes = createProbes(store, drafts);

  // The permission notice follows the selected provider's origins.
  createEffect(
    () => probes.selectedOrigins().join(" "),
    (joined) => {
      void store.checkGrants(joined ? joined.split(" ") : []);
    },
  );

  onSettled(() => {
    const stop = store.start(() => void store.checkGrants(probes.selectedOrigins()));
    const warn = (event: BeforeUnloadEvent) => {
      if (!store.dirty()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      stop();
    };
  });

  return { ...store, ...drafts, ...probes, clearChats };
}

export type Options = ReturnType<typeof createOptions>;
export const OptionsContext = createContext<Options>();
