// Chromium with the extension and nobody attached to its pages. Playwright
// makes every page it controls believe that it is in front and has the focus.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

type Target = { type: string; url: string; webSocketDebuggerUrl: string };
type Reply = {
  id: number;
  error?: { message: string };
  result: {
    result: { value: unknown };
    exceptionDetails?: { exception?: { description?: string } };
  };
};

export type BareWorker = Awaited<ReturnType<typeof connect>>;

/** The extension's worker, reached the way Playwright's own Worker is. */
async function connect(url: string) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let last = 0;
  const waiting = new Map<number, (reply: Reply | Error) => void>();
  const drop = (reason: string) => {
    for (const settle of waiting.values()) settle(new Error(reason));
    waiting.clear();
  };
  socket.addEventListener("close", () => drop("The worker is gone"));
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(String(data)) as Reply;
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  return {
    async evaluate<T, A>(run: (arg: A) => T | Promise<T>, arg?: A): Promise<T> {
      const id = ++last;
      const expression = `(${run})(${JSON.stringify(arg) ?? ""})`;
      const params = { expression, awaitPromise: true, returnByValue: true };
      if (socket.readyState !== WebSocket.OPEN) throw new Error("The worker is gone");
      const reply = await new Promise<Reply | Error>((resolve) => {
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params }));
      });
      if (reply instanceof Error) throw reply;
      const failed = reply.error?.message ?? reply.result.exceptionDetails?.exception?.description;
      if (failed) throw new Error(failed);
      return reply.result.result.value as T;
    },
    close: () => socket.close(),
  };
}

export async function launchBare(extension: string) {
  const profile = mkdtempSync(join(tmpdir(), "sidesloth-bare-"));
  const child = spawn(
    chromium.executablePath(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--disable-component-extensions-with-background-pages",
      "--no-first-run",
      // As administrator, Chromium for Windows would start itself again and leave this process.
      "--do-not-de-elevate",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const exited = () => child.exitCode !== null;
  let browser = "";
  async function ready() {
    const file = readFileSync(join(profile, "DevToolsActivePort"), "utf8");
    const [port, path] = file.split("\n");
    browser = `ws://127.0.0.1:${port}${path}`;
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const targets = (await response.json()) as Target[];
    const target = targets.find(
      (t) => t.type === "service_worker" && t.url.endsWith("/background.js"),
    );
    const client = await connect(target?.webSocketDebuggerUrl ?? "");
    // A worker that was only started to install the extension may be replaced at once.
    await client.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
    return client;
  }
  let client: BareWorker | undefined;
  await expect
    .poll(
      async () => {
        client = await ready().catch(() => undefined);
        return client !== undefined;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  if (!client) throw new Error("No worker");
  const worker = client;
  return {
    worker,
    async close() {
      worker.close();
      // Killing it would leave its helpers behind, still holding the profile.
      const socket = new WebSocket(browser);
      socket.addEventListener("open", () => socket.send('{"id":1,"method":"Browser.close"}'));
      await expect.poll(exited, { timeout: 20_000 }).toBe(true);
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
