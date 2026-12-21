// Only the E2E build has host access to this loopback server. Returning a
// single buffered route.fulfill body would never exercise the patch stream.
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { type Target, targetFor } from "@sidesloth/llm/settings";
import { launch, root } from "../lib/launch.ts";
import { typeAndMeasure } from "../lib/metrics.ts";
import { conversation, seed } from "../lib/seed.ts";

async function duringStream(panel: Page, scenario: string) {
  const answer = panel.locator('[data-message="running"]').filter({ hasText: "bench-stream" });
  const before = await answer.textContent();
  const sample = await typeAndMeasure(panel, scenario);
  const after = await answer.textContent();
  if (!before || !after || after.length <= before.length)
    throw new Error(`no patches during ${scenario}`);
  return sample;
}

export async function streaming(markdown: string) {
  let requests = 0;
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    requests++;
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (content: string) => {
      const data = { choices: [{ index: 0, delta: { content }, finish_reason: null }] };
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    send("bench-stream\n\n");
    let offset = 0;
    const timer = setInterval(() => {
      send(markdown.slice(offset, offset + 32));
      offset += 32;
      if (offset >= markdown.length) offset = 0;
    }, 20);
    res.once("close", () => clearInterval(timer));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing loopback port");
    const baseURL = `http://127.0.0.1:${address.port}/v1`;
    const target: Target = targetFor({ baseURL, apiKey: "", model: "bench" });
    const x = await launch(
      join(root, "apps/extension/.output/chrome-mv3-e2e"),
      `${baseURL}/chat/completions`,
    );
    try {
      const panel = await x.context.newPage();
      await panel.goto(x.panelUrl);
      const replay = conversation(2, null, "agent");
      const tool = replay[1]?.parts.find((part) => part.type === "tool-read_tab");
      if (
        tool?.type !== "tool-read_tab" ||
        tool.state !== "output-available" ||
        typeof tool.output !== "string" ||
        tool.output.length !== 16_000
      )
        throw new Error("missing full-size tool result");
      await seed(panel, replay);
      // Without the new keys the cold start would read "no model" and the gate would pass empty.
      await panel.evaluate((provider) => {
        const chrome = Reflect.get(globalThis, "chrome") as {
          storage: { local: { set(data: unknown): Promise<void> } };
        };
        return chrome.storage.local.set({
          providers: { version: 2, providers: [provider] },
          "model-choice": { selected: { provider: provider.id, model: "bench" }, effort: {} },
        });
      }, target.provider);
      await panel.reload();
      await panel.locator("[data-steps]").waitFor();
      await panel.locator("[data-detach]").click();
      await panel.locator("textarea").fill("继续");
      await panel.locator("[data-send]").click();
      const live = await duringStream(panel, "background stream");
      await panel.reload();
      await panel.locator("[data-steps=work]").click();
      await panel.locator("[data-steps=group]").click();
      await panel.locator("[data-step]").first().click();
      await panel.waitForFunction(
        (output) => document.querySelector("[data-step-detail]")?.textContent === output,
        tool.output,
      );
      const resumed = await duringStream(panel, "reattached stream, tool result expanded");
      if (requests !== 1)
        throw new Error(`expected a single uninterrupted stream, got ${requests}`);
      await panel.locator("[data-stop]").click();
      await panel.locator('[data-message="stopped"]').waitFor();
      return { input: [live, resumed], outside: x.outside.slice() };
    } finally {
      await x.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
