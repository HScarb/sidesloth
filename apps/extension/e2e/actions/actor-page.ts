import { test as base, expect, type Page } from "@playwright/test";
import type { ActorCommand, Performed, Prepared, Pulse, View } from "@sidesloth/actions";

type Answers = {
  view: View;
  prepare: Prepared;
  perform: Performed;
  pulse: Pulse;
};

/** Talks to actor.js in the page itself: the same bundle, without the extension around it. */
export function actorOn(page: Page) {
  const ask = <T extends ActorCommand>(command: T) =>
    page.evaluate(
      (command) => Reflect.get(globalThis, Symbol.for("sidesloth.actor"))(command),
      command as ActorCommand,
    ) as Promise<T["type"] extends keyof Answers ? Answers[T["type"]] : unknown>;
  const look = async (over: { find?: string; within?: number; reach?: number } = {}) => {
    const view = await ask({ type: "view", letter: "a", ...over });
    await ask({ type: "shown" });
    return { ...view, text: (view.lines ?? []).map(([text]) => text).join("\n") };
  };
  return {
    ask,
    look,
    /** The number of the control whose line contains this text. */
    async ref(text: string) {
      const { lines } = await look({ find: text });
      const all = lines.map(([line]) => line).join("\n");
      const at = all.toLowerCase().indexOf(text.toLowerCase());
      const refs = [...all.matchAll(/\[a(\d+)\]/g)];
      // The control named so, or the last one before the text.
      const ref = refs.findLast((match) => match.index <= at) ?? refs[0];
      if (!ref) throw new Error(`No control for ${text} in:\n${all}`);
      return Number(ref[1]);
    },
  };
}

export const test = base.extend<{ open: (html: string) => Promise<ReturnType<typeof actorOn>> }>({
  channel: "chromium",
  open: async ({ page }, use, info) => {
    const script = `${info.config.rootDir}/apps/extension/.output/chrome-mv3/actor.js`;
    await use(async (html) => {
      await page.route("https://page.test/**", (route) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto("https://page.test/");
      await page.addScriptTag({ path: script });
      return actorOn(page);
    });
  },
});
export { expect };
