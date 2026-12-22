// A scripted provider behind the real gateway, for tests of the Agent loop.
import { type CallRecord, createLlm, defaultPrefs, type Target } from "@sidesloth/llm";
import type { ChatMessage, ChatPart, TurnState } from "../src/index";

export const target: Target = {
  provider: {
    id: "p1",
    name: "Script",
    enabled: true,
    protocol: "chat",
    endpoints: { chat: "https://model.test/v1" },
    keys: [],
    headers: [],
    models: [],
    fetchedAt: null,
  },
  model: {
    id: "script",
    enabled: true,
    source: "manual",
    listed: false,
    info: {},
    prefs: defaultPrefs(),
  },
  protocol: "chat",
  effort: "high",
};
export function user(text = "Compare"): ChatMessage {
  return {
    id: "q",
    role: "user",
    metadata: { mode: "agent", createdAt: 0, windowId: 1 },
    parts: [{ type: "text", text }],
  };
}
export function reply(
  parts: ChatPart[] = [],
  turn: TurnState = { status: "running" },
  calls: CallRecord[] = [],
): ChatMessage {
  return {
    id: "a",
    role: "assistant",
    metadata: {
      mode: "agent",
      createdAt: 0,
      updatedAt: 0,
      model: "test",
      runId: "run",
      calls,
      turn,
    },
    parts,
  };
}
type Call = { name: string; arguments: string; id?: string };
export type Step =
  | { think: string; say: string | Call[] }
  | string
  | Call[]
  | { status: number; message: string }
  | { finish: string };
// Exercise the SDK's actual tool approval and UI streams, with no live provider.
export function provider(script: Step[]) {
  const requests: string[] = [];
  const llm = createLlm(target, {
    fetch: async (_, init) => {
      requests.push(String(init?.body));
      const next = script.shift() ?? "unexpected";
      const thinks = typeof next === "object" && "think" in next;
      const step = thinks ? next.say : next;
      if (typeof step === "object" && "status" in step)
        return Response.json({ error: { message: step.message } }, { status: step.status });
      const chunk = (delta: unknown, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id: "replay", model: "script", created: 0, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      const stream = Array.isArray(step)
        ? step
            .map(({ id, ...fn }, index) =>
              chunk({
                tool_calls: [
                  {
                    type: "function",
                    id: id ?? `call-${requests.length}-${index}`,
                    index,
                    function: fn,
                  },
                ],
              }),
            )
            .join("")
        : chunk({ content: typeof step === "string" ? step : "partial" });
      return new Response(
        `${thinks ? chunk({ reasoning_content: next.think }) : ""}${stream}${chunk({}, Array.isArray(step) ? "tool_calls" : typeof step === "string" ? "stop" : step.finish)}data: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  return { llm, requests };
}
