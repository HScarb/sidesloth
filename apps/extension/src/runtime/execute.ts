import {
  ask,
  type ChatPart,
  historyOf,
  runAgent,
  summarize,
  type TurnState,
} from "@sidesloth/core";
import { contextWindowOf, createLlm, providerOrigins } from "@sidesloth/llm";
import { browser } from "wxt/browser";
import { createAgentTabs } from "../platform/agent-tabs";
import { createGuardedFetch } from "../platform/guarded-fetch";
import { matchesPage, read, type Snapshot } from "../platform/page-access";
import { loadProviders } from "../platform/settings";
import { type Execution, sourceOf } from "./runtime";

/** The provider's saved addresses at the moment of each request: edits and removals apply at once. */
async function savedOrigins(providerId: string) {
  const read = await loadProviders();
  const provider = read.status === "ok" && read.value.providers.find((p) => p.id === providerId);
  return provider ? providerOrigins(provider) : [];
}

export async function execute(job: Execution): Promise<TurnState> {
  const { messages, target, signal, update, onRead } = job;
  const user = messages.at(-2);
  if (!user || !("windowId" in user.metadata)) throw Error("Missing question");
  const { windowId, mode, kind } = user.metadata;
  const llm = createLlm(target, {
    fetch: createGuardedFetch(() => savedOrigins(target.provider.id)),
  });
  const opts = {
    signal,
    outputLang: browser.i18n.getUILanguage(),
    contextTokens: contextWindowOf(target.model) ?? undefined,
  };
  if (mode === "agent") {
    const tabs = createAgentTabs(windowId, signal, onRead);
    return runAgent({ messages, llm, tabs, update, source: sourceOf(target), ...opts });
  }

  const page = user.parts.find((part) => part.type === "data-page")?.data;
  const question = user.parts.find((part) => part.type === "text")?.text ?? "";
  let snapshot: Snapshot | undefined;
  if (page) {
    onRead(new URL(page.url).origin);
    const tab = await browser.tabs.get(page.tabId).catch(() => undefined);
    if (!matchesPage(tab, windowId, page)) {
      return { status: "failed", kind: "error", pageError: "changed" };
    }
    if (signal.aborted) return { status: "stopped" };
    const result = await read(page, signal);
    if (!result.ok) {
      if (result.reason === "cancelled") return { status: "stopped" };
      return {
        status: "failed",
        kind: "error",
        pageError: result.reason === "navigated" ? "changed" : result.reason,
      };
    }
    snapshot = result.snapshot;
  }
  const flow =
    kind === "summary" && snapshot
      ? summarize(snapshot.doc, llm, opts)
      : ask(
          {
            question,
            docs: snapshot ? [snapshot.doc] : [],
            history: historyOf(messages.slice(0, -2)),
          },
          llm,
          opts,
        );
  let sources: ChatPart[] = [];
  let thought: Extract<ChatPart, { type: "reasoning" }> | undefined;
  let text = "";
  const parts = () => {
    const result = [...sources];
    if (thought) result.push(thought);
    if (text) result.push({ type: "text", text });
    return result;
  };
  for await (const event of flow) {
    if (signal.aborted) return { status: "stopped" };
    switch (event.type) {
      case "progress":
        job.progress({ done: event.done, total: event.total });
        break;
      case "sources": {
        if (!page || !snapshot) break;
        const { documentId } = snapshot;
        sources = [
          {
            type: "data-sources",
            data: event.sources.map((source) => ({ ...source, ...page, documentId })),
          },
        ];
        await update(sources, [], false);
        break;
      }
      case "reasoning":
        thought = {
          type: "reasoning",
          text: (thought?.text ?? "") + event.text,
          state: text ? "done" : "streaming",
        };
        await update(parts(), [], false);
        break;
      case "text":
        if (thought?.state === "streaming") thought = { ...thought, state: "done" };
        text += event.text;
        await update(parts(), [], false);
        break;
      case "end":
        if (thought?.state === "streaming") thought = { ...thought, state: "done" };
        await update(parts(), [...event.calls], false);
        if (event.outcome === "cancelled") return { status: "stopped" };
        if (event.outcome === "failed")
          return { status: "failed", kind: "error", error: event.error ?? undefined };
        if (event.finish === "length" || event.finish === "content-filter")
          return { status: "failed", kind: "cut-off" };
        if (text.trim()) return { status: "done" };
    }
  }
  return { status: "failed", kind: "error" };
}
