import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { clickPanel, panelValues } from "./panel";

declare const chrome: typeof browser;

async function fixtureTab(helper: Page) {
  return helper.evaluate(async () => {
    const current = await chrome.windows.getCurrent();
    const active = await chrome.tabs.query({ active: true });
    const tab = active.find((candidate) => candidate.windowId !== current.id);
    if (!tab?.id) throw new Error("Missing active tab in the separate fixture window");
    return { tabId: tab.id, windowId: tab.windowId, url: tab.url };
  });
}

async function panels(helper: Page) {
  return helper.evaluate(async () => ({
    contexts: (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).length,
    views: chrome.extension
      .getViews()
      .filter((view) => view !== window)
      .map((view) => {
        const panel = "document" in view ? (view.document as Document) : null;
        return {
          title: panel?.querySelector("[data-page-title]")?.textContent,
          access: panel?.querySelector("[data-access]")?.getAttribute("data-access"),
        };
      })
      .sort((first, second) => (first.title ?? "").localeCompare(second.title ?? "")),
  }));
}

test("a regular panel tab only verifies input and startup, without granting page access", async ({
  panelTab,
}) => {
  const input = panelTab.getByRole("textbox");
  await input.fill("test input");
  await expect(input).toHaveValue("test input");
  expect(
    await panelTab.evaluate(() => performance.getEntriesByName("sidesloth:input-ready").length),
  ).toBe(1);
  expect(await panels(panelTab)).toEqual({ contexts: 0, views: [] });
});

test("the panel offers history and new chat without a duplicate title bar and follows the system theme", async ({
  panelTab,
}) => {
  await expect(panelTab.getByRole("textbox")).toBeVisible();
  await expect(panelTab.locator("header").getByRole("img", { name: "sidesloth" })).toHaveCount(0);
  await expect(panelTab.locator("[data-suggestion]")).toHaveCount(3);
  await expect(panelTab.getByRole("button", { name: /history|历史/i })).toBeVisible();
  await expect(
    panelTab.getByRole("button", { name: /new (chat|conversation)|新对话/i }),
  ).toBeVisible();
  const mark = panelTab.getByRole("img", { name: "sidesloth" });
  for (const [colorScheme, background, file] of [
    ["light", "rgb(242, 242, 244)", "mark.svg"],
    ["dark", "rgb(32, 32, 35)", "mark-dark.svg"],
  ] as const) {
    await panelTab.emulateMedia({ colorScheme });
    await expect(panelTab.locator("body")).toHaveCSS("background-color", background);
    await expect(mark).toBeVisible();
    await expect(mark).toHaveJSProperty(
      "currentSrc",
      new URL(`/brand/${file}`, panelTab.url()).href,
    );
    await mark.evaluate((img: HTMLImageElement) => img.decode());
  }
});

const locked = (title: string) => ({ title, access: "needs-grant" });

test("opening the side panel without an action does not grant activeTab", async ({
  page: fixture,
  panelTab,
}) => {
  await fixture.goto("https://one.test/");
  await fixture.bringToFront();
  const tab = await fixtureTab(panelTab);
  await panelTab.evaluate((tabId) => chrome.sidePanel.open({ tabId }), tab.tabId);
  await expect
    .poll(() => panels(panelTab))
    .toEqual({
      contexts: 1,
      views: [locked("one.test")],
    });
  expect(await panelValues(panelTab, "[data-doc]")).toEqual([]);
  await clickPanel(panelTab, "[data-page]");
  await expect.poll(() => panelValues(panelTab, "[data-grant]")).toHaveLength(1);
});

test("the extension action grants only the selected page and each panel follows its own window", async ({
  context,
  page: first,
  panelTab,
  triggerAction,
}) => {
  await first.goto("https://one.test/");
  await first.bringToFront();
  const tab = await fixtureTab(panelTab);
  const injected = await panelTab.evaluate((tabId) => {
    return chrome.scripting.executeScript({ target: { tabId }, files: ["/reader.js"] }).then(
      () => true,
      () => false,
    );
  }, tab.tabId);
  expect(injected).toBe(false);
  expect(tab.url).toBe(first.url());
  await triggerAction(first);
  const readable = (title: string) => ({ title, access: "granted" });
  const one = readable("one.test");
  const two = readable("two.test");
  const three = readable("three.test");
  await expect.poll(() => panels(panelTab)).toEqual({ contexts: 1, views: [one] });
  await triggerAction(first);
  await expect.poll(() => panels(panelTab)).toEqual({ contexts: 1, views: [one] });

  const switched = context.waitForEvent("page");
  await panelTab.evaluate(
    (windowId) => chrome.tabs.create({ windowId, url: "about:blank" }),
    tab.windowId,
  );
  const second = await switched;
  await second.goto("https://two.test/");
  await second.bringToFront();
  await expect
    .poll(() => panels(panelTab))
    .toEqual({
      contexts: 1,
      views: [locked("two.test")],
    });
  await triggerAction(second);
  await expect.poll(() => panels(panelTab)).toEqual({ contexts: 1, views: [two] });

  const created = context.waitForEvent("page");
  await panelTab.evaluate(() => chrome.windows.create({ url: "about:blank" }));
  const third = await created;
  await third.goto("https://three.test/");
  await third.bringToFront();
  await triggerAction(third);
  await expect.poll(() => panels(panelTab)).toEqual({ contexts: 2, views: [three, two] });
  await first.bringToFront();
  await expect.poll(() => panels(panelTab)).toEqual({ contexts: 2, views: [one, three] });
});

test("reader leaves no globals, storage is private and highlight.js installs no message listeners", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await fixture.goto("https://one.test/");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(async () => (await panels(panelTab)).views[0]?.access).toBe("granted");
  const probe = await panelTab.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://one.test/*" });
    if (!tab?.id) throw new Error("Missing target");
    const target = { tabId: tab.id };
    const keys = async () => {
      const [result] = await chrome.scripting.executeScript({
        target,
        func: () => Reflect.ownKeys(globalThis).map(String),
      });
      if (!result?.result) throw new Error("Missing isolated world");
      return result.result;
    };
    const before = await keys();
    const [read] = await chrome.scripting.executeScript({ target, files: ["/reader.js"] });
    const added = (await keys()).filter((key) => !before.includes(key));
    const [storage] = await chrome.scripting.executeScript({
      target,
      func: async () => {
        const event = chrome.runtime.onMessage;
        const original = event.addListener.bind(event);
        let count = 0;
        event.addListener = (listener) => {
          count++;
          original(listener);
        };
        Reflect.set(globalThis, "listenerCount", () => count);
        try {
          await chrome.storage.local.get("private-test");
          return "readable";
        } catch {
          return "blocked";
        }
      },
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await chrome.scripting.executeScript({ target, files: ["/highlight.js"] });
    }
    const [listeners] = await chrome.scripting.executeScript({
      target,
      func: () => Reflect.get(globalThis, "listenerCount")(),
    });
    return {
      read,
      added,
      storage: storage?.result,
      count: listeners?.result,
    };
  });
  expect(probe.read).toMatchObject({
    result: { ok: true, doc: { title: "one.test" } },
    documentId: expect.any(String),
  });
  expect(probe.added).toEqual([]);
  expect(probe.storage).toBe("blocked");
  expect(probe.count).toBe(0);
});
