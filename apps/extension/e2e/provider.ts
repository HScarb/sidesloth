import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { expect } from "@playwright/test";
import type { ToolName } from "@sidesloth/core/tools";
import { test as base } from "./fixtures";
import { providerSettings, storeModels } from "./models";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../packages/llm/test/fixtures/${name}`, import.meta.url), "utf8");
const recordings = {
  chat: fixture("openai-stream.sse"),
  anthropic: fixture("anthropic-stream.sse"),
};

let toolCalls = 0;
/** No headers until the test writes. Keep one real HTTP connection open across panel lifetimes. */
function reply(path: string, body: string, response: ServerResponse) {
  const protocol = path.endsWith("/messages") ? "anthropic" : "chat";
  const model = (() => {
    try {
      return String((JSON.parse(body) as { model?: unknown }).model ?? "");
    } catch {
      return "";
    }
  })();
  response.setHeader("Content-Type", "text/event-stream");
  const chunk = (delta: object, finish_reason: string | null = null) => {
    const choices = [{ index: 0, delta, finish_reason }];
    const data = {
      id: "chatcmpl-e2e",
      object: "chat.completion.chunk",
      created: 1765900000,
      model: "main-model",
      choices,
    };
    response.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const end = (reason: string) => {
    chunk({}, reason);
    response.end("data: [DONE]\n\n");
  };
  return {
    path,
    protocol,
    model,
    body,
    closed: () => response.destroyed,
    replay: () => response.end(recordings[protocol]),
    think: (text: string) => chunk({ content: null, reasoning_content: text }),
    write: (content: string) => chunk({ content }),
    finish(content: string) {
      chunk({ content });
      end("stop");
    },
    cutOff: () => end("length"),
    tool(name: ToolName, input: object) {
      chunk({
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: `call_${name}_${++toolCalls}`,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          },
        ],
      });
      end("tool_calls");
    },
  };
}

type Reply = ReturnType<typeof reply>;
type Provider = { calls: Reply[]; baseURL: string; next(): Promise<Reply> };

/** One local provider that answers Chat Completions and Anthropic Messages, and lists its models. */
export const MODELS = ["main-model", "claude-e2e"];

export const test = base.extend<{ provider: Provider }>({
  build: "chrome-mv3-e2e",
  provider: async ({ context, panelTab }, use) => {
    const calls: Reply[] = [];
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ data: MODELS.map((id) => ({ id })) }));
        return;
      }
      // Only Chat Completions and Anthropic Messages are served; Responses and Gemini are not found.
      if (req.method !== "POST" || !/^\/v1\/(chat\/completions|messages)$/.test(req.url ?? "")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end('{"error":{"message":"not found"}}');
        return;
      }
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (data) => {
        body += data;
      });
      req.on("end", () => calls.push(reply(req.url ?? "", body, res)));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing provider address");
      const baseURL = `http://127.0.0.1:${address.port}/v1`;
      await context.route(`http://127.0.0.1:${address.port}/**`, (route) => route.continue());
      await storeModels(
        panelTab,
        providerSettings({
          endpoints: { chat: baseURL, anthropic: baseURL },
          models: [{ id: "main-model" }, { id: "claude-e2e", protocol: "anthropic" }],
        }),
      );
      let seen = 0;
      await use({
        calls,
        baseURL,
        async next() {
          await expect
            .poll(() => calls.length, { message: `Expected provider request ${seen + 1}` })
            .toBeGreaterThan(seen);
          const call = calls[seen++];
          if (!call) throw new Error("Missing provider request");
          return call;
        },
      });
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  },
});
