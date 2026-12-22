// The production driver, page-actor.ts, against a real tab: its calls to
// chrome.* are carried out by the extension's own worker.

import type { PageStep, View } from "@sidesloth/actions";
import type { AgentPage, Outcome } from "@sidesloth/core";
import type { browser } from "wxt/browser";
import type { BareWorker } from "./bare";

declare const chrome: typeof browser;

type Injection = {
  target: { tabId: number; documentIds?: string[] };
  files?: string[];
  args?: unknown[];
};

/** The driver binds chrome when it is first loaded, so every test goes through the same stand-in. */
let worker: BareWorker;

export async function driverFor(current: BareWorker, tabId: number) {
  worker = current;
  const executeScript = ({ target, files, args }: Injection) =>
    worker.evaluate(
      ({ target, files, args }) =>
        files
          ? chrome.scripting.executeScript({ target: target as never, files: files as never })
          : chrome.scripting.executeScript({
              target: target as never,
              args: args as never,
              func: (command: never) =>
                Reflect.get(globalThis, Symbol.for("sidesloth.actor"))(command),
            }),
      { target, files, args: args ?? [] },
    );
  const get = (id: number) => worker.evaluate((id) => chrome.tabs.get(id), id);
  const fake = { runtime: { id: "test" }, scripting: { executeScript }, tabs: { get } };
  Object.assign(globalThis, { chrome: fake });
  const { createAgentPage } = await import("../../src/platform/page-actor");
  const [main] = await executeScript({ target: { tabId }, files: ["/actor.js"] });
  if (!main?.documentId) throw new Error("actor.js was not injected");
  const page: AgentPage = createAgentPage(
    { tabId, documentId: main.documentId, url: "", title: "" },
    new AbortController().signal,
  );
  const look = async (find?: string) => {
    const view = (await page.view({ letter: "a", find })) as View;
    await page.shown();
    return view.lines.map(([line]) => line);
  };
  return {
    page,
    /** Finds the control by its role and name and does one step to it. */
    async act(what: string, step: Omit<PageStep, "ref">): Promise<Outcome> {
      const name = what.replace(/^.*?"|"$/g, "");
      const line = (await look(name)).find((l) => l.includes(`] ${what}`));
      const at = line?.indexOf(`] ${what}`) ?? -1;
      const ref = /\[a(\d+)$/.exec(line?.slice(0, at) ?? "")?.[1];
      if (!ref) throw new Error(`No ${what} in\n${(await look()).join("\n")}`);
      const full = { ...step, ref: Number(ref) };
      const prepared = await page.prepare(full, "a");
      return prepared.ok ? page.perform(full, { guard: true }) : prepared;
    },
  };
}
