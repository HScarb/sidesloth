import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { expect } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test as base } from "./fixtures";

declare const chrome: typeof browser;

const recording = readFileSync(
  new URL("../../../packages/llm/test/fixtures/openai-stream.sse", import.meta.url),
  "utf8",
);

/** No headers until the test writes. Keep one real HTTP connection open across panel lifetimes. */
function reply(body: string, response: ServerResponse) {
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
    body,
    closed: () => response.destroyed,
    replay: () => response.end(recording),
    write: (content: string) => chunk({ content }),
    finish(content: string) {
      chunk({ content });
      end("stop");
    },
    tool(name: "list_tabs" | "read_tab", input: object) {
      chunk({
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: `call_${name}`,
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
type Provider = { calls: Reply[]; next(): Promise<Reply> };

export const test = base.extend<{ provider: Provider }>({
  build: "chrome-mv3-e2e",
  provider: async ({ context, panelTab }, use) => {
    const calls: Reply[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (data) => {
        body += data;
      });
      req.on("end", () => calls.push(reply(body, res)));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing provider address");
      const baseURL = `http://127.0.0.1:${address.port}/v1`;
      await context.route(`${baseURL}/chat/completions`, (route) => route.continue());
      await panelTab.evaluate(
        (baseURL) =>
          chrome.storage.local.set({
            settings: {
              version: 1,
              provider: {
                kind: "openai-compatible",
                baseURL,
                apiKey: "",
                mainModel: "main-model",
                cheapModel: null,
              },
            },
          }),
        baseURL,
      );
      let seen = 0;
      await use({
        calls,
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
