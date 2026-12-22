import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { PageStep } from "@sidesloth/actions";
import { build } from "vite";
import type { browser } from "wxt/browser";
import { type BareWorker, launchBare } from "./bare";
import { driverFor } from "./driver";

declare const chrome: typeof browser;

const OUT = "bench/results/components";
test.beforeAll(async () => {
  await build({
    root: "bench/components",
    base: "./",
    configFile: false,
    logLevel: "error",
    build: { outDir: "../results/components", emptyOutDir: true, chunkSizeWarningLimit: 9999 },
  });
});

async function serve() {
  const server = createServer((request, response) => {
    const path = request.url === "/" ? "/index.html" : (request.url ?? "").split("?")[0];
    try {
      const body = readFileSync(`${OUT}${path}`);
      const type = path?.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8";
      response.writeHead(200, { "Content-Type": type }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

type Step = [what: string, step: Omit<PageStep, "ref">];
const fill = (what: string, value: string): Step => [what, { do: "fill", value }];
const click = (what: string): Step => [what, { do: "click" }];
const pick = (id: string, option = "Banana"): Step[] => [
  click(`combobox "${id}"`),
  click(`option "${option}"`),
];
const LINES = "第一行 one\nsecond line";

/** What an agent would do with each component, and the value it must then hold. */
const cases: Record<string, { steps: Step[]; value: unknown }> = {
  input: { steps: [fill('textbox "plain input"', "王芳")], value: "王芳" },
  textarea: { steps: [fill('textbox "plain textarea"', LINES)], value: LINES },
  checkbox: { steps: [fill('checkbox "plain checkbox"', "true")], value: true },
  select: { steps: [fill('combobox "plain select"', "Cherry")], value: "Cherry" },
  "radix-checkbox": { steps: [fill('checkbox "radix checkbox"', "true")], value: true },
  "radix-select": { steps: pick("radix select"), value: "Banana" },
  "radix-menu": {
    steps: [click('button "radix menu"'), click('menuitem "Cherry"')],
    value: "Cherry",
  },
  "radix-dialog": {
    steps: [
      click('button "radix dialog"'),
      fill('textbox "radix dialog input"', "x"),
      click('button "Close"'),
    ],
    value: "x",
  },
  "antd-input": { steps: [fill('textbox "antd input"', "a b")], value: "a b" },
  "antd-checkbox": { steps: [fill('checkbox "antd checkbox"', "true")], value: true },
  "antd-select": {
    steps: [click('combobox "antd select"'), click('option "Banana"')],
    value: "Banana",
  },
  "mui-input": { steps: [fill('textbox "mui input"', "z")], value: "z" },
  "mui-checkbox": { steps: [fill('checkbox "mui checkbox"', "true")], value: true },
  "mui-select": { steps: pick("mui select", "Apple"), value: "Apple" },
  "mui-autocomplete": {
    steps: [fill('combobox "mui autocomplete"', "Che"), click('option "Cherry"')],
    value: "Cherry",
  },
  lexical: {
    steps: [fill('textbox "lexical editor"', LINES)],
    value: expect.stringMatching(/^第一行 one\n+second line$/),
  },
  tiptap: { steps: [fill('textbox "tiptap editor"', LINES)], value: LINES },
  slate: { steps: [fill('textbox "slate editor"', LINES)], value: LINES },
  quill: { steps: [fill('textbox "quill editor"', LINES)], value: LINES },
  codemirror: { steps: [fill('textbox "codemirror editor"', LINES)], value: LINES },
  // Last: in a tab that is not drawn, its fade-out never ends and it stays in the way.
  "antd-modal": {
    steps: [
      click('button "antd modal"'),
      fill('textbox "antd modal input"', "y"),
      click('button "OK"'),
    ],
    value: "y",
  },
};

/** Reads the page through the extension: nothing else is attached to it. */
const inPage = (worker: BareWorker, tabId: number) =>
  worker.evaluate(async (tabId) => {
    const [main] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        focused: document.hasFocus(),
        visible: document.visibilityState,
        values: Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>("[data-value]")].map((e) => [
            e.dataset.value ?? "",
            JSON.parse(e.textContent || "null") as unknown,
          ]),
        ),
      }),
    });
    return main?.result;
  }, tabId);

const expected = Object.fromEntries(Object.entries(cases).map(([id, { value }]) => [id, value]));
const modes = {
  "in front": { focused: true, visible: "visible" },
  // Without the focus as well. Headless Chromium has no window that is visible and lacks it.
  "in a background tab": { focused: false, visible: "hidden" },
};

for (const [mode, state] of Object.entries(modes)) {
  test(`every component takes what it is given, ${mode}`, async () => {
    test.setTimeout(180_000);
    const site = await serve();
    const { worker, close } = await launchBare(resolve("apps/extension/.output/chrome-mv3"));
    try {
      const tabId = await worker.evaluate(
        async ({ url, mode }) => {
          const tab = await chrome.tabs.create({ url, active: true });
          if (mode === "in a background tab") await chrome.tabs.create({ url: "about:blank" });
          return tab.id ?? -1;
        },
        { url: site.url, mode },
      );
      await expect
        .poll(async () => (await inPage(worker, tabId).catch(() => null))?.values)
        .toHaveProperty("codemirror");
      expect(await inPage(worker, tabId)).toMatchObject(state);
      const driver = await driverFor(worker, tabId);
      const failed: Record<string, string> = {};
      for (const [id, { steps }] of Object.entries(cases)) {
        for (const [what, step] of steps) {
          const outcome = await driver.act(what, step);
          if (outcome.ok) continue;
          failed[id] = `${what}: ${outcome.error} ${outcome.detail.join()}`;
          break;
        }
      }
      if (state.visible === "hidden")
        expect(await driver.act(...fill('textbox "plain input"', "again"))).toMatchObject({
          error: "asleep",
        });
      await driver.page.release();
      expect(failed).toEqual({});
      const after = await inPage(worker, tabId);
      expect(after?.values).toEqual(expected);
      // Working on a page must not bring it to the front.
      expect(after).toMatchObject(state);
    } finally {
      await close();
      await site.close();
    }
  });
}
