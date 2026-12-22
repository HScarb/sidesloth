import {
  type AgentTab,
  type AnswerEvent,
  type ChatMessage,
  type ChatPart,
  type FlowOptions,
  runAgent,
} from "@sidesloth/core";
import { type CallRecord, createLlm, type Llm, targetFor } from "@sidesloth/llm";
import type { PageDoc } from "@sidesloth/perception";

/**
 * Script the provider, not the tools: the gateway still parses SSE, validates inputs and runs each call.
 * With `reuse` it answers at once, from what earlier turns read.
 */
export function tabReplay(queries: string[], reuse = false) {
  let step = reuse ? 2 : 0;
  return createLlm(
    targetFor({ baseURL: "https://replay.invalid/v1", apiKey: "", model: "scripted-tabs" }),
    {
      fetch: async (_, init) => {
        const { messages } = JSON.parse(String(init?.body)) as {
          messages: { role: string; content: string }[];
        };
        const results = messages.filter((m) => m.role === "tool").map((m) => m.content);
        const calls =
          step === 0
            ? [{ name: "list_tabs", arguments: "{}" }]
            : step === 1
              ? queries.map((query, index) => ({
                  name: "read_tab",
                  arguments: JSON.stringify({ tabId: index + 1, query }),
                }))
              : [];
        const chunk = (delta: unknown, finish_reason: string | null = null) =>
          `data: ${JSON.stringify({ id: `replay-${step}`, model: "scripted-tabs", created: 0, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
        let stream = "";
        if (calls.length) {
          for (const [index, fn] of calls.entries())
            stream += chunk({
              tool_calls: [{ index, id: `call-${step}-${index}`, type: "function", function: fn }],
            });
        } else {
          // Cite only a passage actually returned by the matching tab.
          const lines = queries.map((query, index) => {
            const read = reuse ? results.join("\n") : results[index + 1];
            const hits = read?.matchAll(/^\[(\d+)\] ([\s\S]*?)(?=^\[\d+\]|<\/page>)/gm) ?? [];
            const match = Array.from(hits).find((hit) =>
              hit[2]?.toLowerCase().includes(query.toLowerCase()),
            );
            return match ? `${query} [${match[1]}]` : "not found";
          });
          stream += chunk({ content: lines.join("\n") });
        }
        step++;
        return new Response(
          `${stream}${chunk({}, calls.length ? "tool_calls" : "stop")}data: [DONE]\n\n`,
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    },
  );
}

export async function evaluateAgent(
  docs: PageDoc[],
  question: string,
  llm: Llm,
  opts: FlowOptions,
  earlier: readonly ChatMessage[] = [],
) {
  const listed: AgentTab[] = docs.map(({ title, url }, i) => ({
    tabId: i + 1,
    title,
    url,
    loaded: true,
    access: "granted",
  }));
  const messages: ChatMessage[] = [
    ...earlier,
    {
      id: "q",
      role: "user",
      metadata: { mode: "agent", windowId: 1, createdAt: 0 },
      parts: [{ type: "text", text: question }],
    },
    {
      id: "a",
      role: "assistant",
      metadata: {
        mode: "agent",
        createdAt: 0,
        updatedAt: 0,
        calls: [],
        model: "eval",
        runId: "eval",
        turn: { status: "running" },
      },
      parts: [],
    },
  ];
  let parts: ChatPart[] = [];
  let calls: CallRecord[] = [];
  const turn = await runAgent({
    messages,
    llm,
    ...opts,
    tabs: {
      list: async () => listed,
      inspect: async (id) => listed.find((t) => t.tabId === id),
      read: async ({ tabId }) => {
        const doc = docs[tabId - 1];
        return doc ? { doc, documentId: `fixture-${tabId}` } : "Tab missing";
      },
      // These questions are about what pages say; operating them is bench/actions.
      attach: async () => "This page cannot be operated.",
      open: async () => "No page can be opened.",
    },
    update: async (next, records) => {
      parts = next;
      calls = records;
    },
  });
  const sources = parts.find((p) => p.type === "data-sources")?.data ?? [];
  const text = parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
  const end: Extract<AnswerEvent, { type: "end" }> = {
    type: "end",
    calls,
    outcome: turn.status === "done" ? "success" : "failed",
    error: turn.status === "failed" ? (turn.error ?? null) : null,
    finish: calls.at(-1)?.finish ?? null,
    invalidCitations: text.match(/\[\d+(?:,\s*\d+)*\](?!\()/g)?.length ?? 0,
  };
  const [asked, answer] = messages.slice(-2) as [ChatMessage, ChatMessage];
  const done: ChatMessage = {
    ...answer,
    parts,
    metadata: { ...answer.metadata, calls, turn } as ChatMessage["metadata"],
  };
  return { text, sources, end, messages: [...earlier, asked, done] };
}
