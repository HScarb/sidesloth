import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { clickPanel, closePanel, panelValues } from "./panel";
import { test } from "./provider";

declare const chrome: typeof browser;

const NEWS = "https://fixture.test/zh-short-news";
const offered = (helper: Page) => panelValues(helper, "[data-add-excerpt]");
const excerpts = (helper: Page) => panelValues(helper, "[data-excerpt]", "data-excerpt");

/** Selects the first paragraph of the page's text and returns it. */
const selectParagraph = (page: Page) =>
  page.evaluate(() => {
    const paragraph = [...document.querySelectorAll("p")].find(
      (p) => (p.textContent?.trim().length ?? 0) > 30,
    );
    if (!paragraph) throw new Error("Missing paragraph");
    getSelection()?.selectAllChildren(paragraph);
    return getSelection()?.toString().trim() ?? "";
  });

async function ask(helper: Page, question: string) {
  await helper.evaluate((question) => {
    const view = chrome.extension.getViews().find((view) => view !== window);
    const input = (view as Window | undefined)?.document.querySelector("textarea");
    if (!input) throw new Error("Missing panel input");
    input.value = question;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, question);
  await expect.poll(() => panelValues(helper, "[data-send]:enabled")).toHaveLength(1);
  await clickPanel(helper, "[data-send]");
}

test("text selected on two tabs is added, sent in full and found again on its page", async ({
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  await page.goto(NEWS);
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  expect(await offered(panelTab)).toEqual([]);
  const text = await selectParagraph(page);
  await expect.poll(() => offered(panelTab)).toEqual([expect.stringContaining(text.slice(0, 20))]);
  // A new title must not connect a second time or lose the selection.
  await page.evaluate(() => {
    document.title = "(1) New title";
  });
  await clickPanel(panelTab, "[data-add-excerpt]");
  await expect.poll(() => excerpts(panelTab)).toEqual(["1"]);
  expect(await offered(panelTab)).toEqual([]);

  const second = await page.context().newPage();
  await second.goto("https://one.test/");
  // Put it in the panel's own window.
  await panelTab.evaluate(async () => {
    const [news] = await chrome.tabs.query({ url: "https://fixture.test/*" });
    const [one] = await chrome.tabs.query({ url: "https://one.test/" });
    if (!news || !one?.id) throw new Error("Missing tabs");
    if (one.windowId !== news.windowId)
      await chrome.tabs.move(one.id, { windowId: news.windowId, index: -1 });
    await chrome.tabs.update(one.id, { active: true });
  });
  await expect.poll(() => panelValues(panelTab, "[data-page-title]")).toEqual(["one.test"]);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  await second.evaluate(() => getSelection()?.selectAllChildren(document.body));
  await expect.poll(() => offered(panelTab)).toEqual([expect.stringContaining("Local page")]);
  await clickPanel(panelTab, "[data-add-excerpt]");
  await expect.poll(() => excerpts(panelTab)).toEqual(["1", "2"]);

  await ask(panelTab, "Compare 1 and 2");
  const call = await provider.next();
  const request = JSON.parse(call.body) as { messages: { content: string }[] };
  const content = request.messages.at(-1)?.content ?? "";
  expect(content).toContain(`>\n${text}\n</excerpt>`);
  expect(content).toContain(">\nLocal page\n</excerpt>\nCompare 1 and 2");
  call.finish("Done.");
  await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  expect(await excerpts(panelTab)).toEqual([]);

  await clickPanel(panelTab, "[data-sent-excerpt='1']");
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...(CSS.highlights.get("sidesloth-cite") ?? [])].map((r) => (r as Range).toString()),
      ),
    )
    .toEqual([expect.stringContaining(text.slice(0, 20))]);
  expect(await panelValues(panelTab, "[data-fallback]")).toEqual([]);
});

test("form fields are never offered, reloading reconnects and closing the panel lets go", async ({
  page,
  panelTab,
  triggerAction,
  provider,
}) => {
  await page.goto(NEWS);
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  const fill = () =>
    page.evaluate(() => {
      for (const field of [document.createElement("textarea"), document.createElement("input")]) {
        field.value = "secret words";
        document.body.append(field);
      }
    });
  await fill();
  await selectParagraph(page);
  await expect.poll(() => offered(panelTab)).toHaveLength(1);
  for (const field of ["textarea", "input"]) {
    await page.locator(field).last().selectText();
    await expect.poll(() => offered(panelTab)).toEqual([]);
    await selectParagraph(page);
    await page.locator(field).last().blur();
    await selectParagraph(page);
    await page.evaluate(() => document.dispatchEvent(new Event("selectionchange")));
    await expect.poll(() => offered(panelTab)).toHaveLength(1);
  }

  await page.reload();
  await expect.poll(() => offered(panelTab)).toEqual([]);
  await page.waitForLoadState();
  await expect
    .poll(async () => {
      await selectParagraph(page);
      return (await offered(panelTab)).length;
    })
    .toBe(1);

  // Count what the isolated world still listens to after the panel is gone.
  const probe = (action: "wrap" | "count") =>
    panelTab.evaluate(async (action) => {
      const [tab] = await chrome.tabs.query({ url: "https://fixture.test/*" });
      if (!tab?.id) throw new Error("Missing page");
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [action],
        func: (action) => {
          const scope = globalThis as { removed?: number };
          if (action === "wrap") {
            scope.removed = 0;
            const remove = document.removeEventListener.bind(document);
            document.removeEventListener = ((type: string, fn: EventListener) => {
              if (type === "selectionchange") scope.removed = (scope.removed ?? 0) + 1;
              remove(type, fn);
            }) as typeof document.removeEventListener;
          }
          return scope.removed;
        },
      });
      return result?.result;
    }, action);
  expect(await probe("wrap")).toBe(0);
  await closePanel(panelTab);
  await expect.poll(() => probe("count")).toBe(1);
  expect(provider.calls).toHaveLength(0);
});

test("the context menu's text reaches the open panel, and an editable field is refused", async ({
  context,
  page,
  panelTab,
  triggerAction,
  provider,
}) => {
  await page.goto(NEWS);
  await page.bringToFront();
  await triggerAction(page);
  await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
  const text = await selectParagraph(page);
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error("Missing extension worker");
  // Playwright cannot open the browser's own menu, so deliver its event. sidePanel.open is
  // refused without a real click, which must not lose the text.
  const click = (editable: boolean) =>
    worker.evaluate(
      async ({ editable, text }) => {
        const [tab] = await chrome.tabs.query({ url: "https://fixture.test/*" });
        const event = chrome.contextMenus.onClicked as unknown as {
          dispatch(info: object, tab: unknown): void;
        };
        event.dispatch({ menuItemId: "add-excerpt", editable, selectionText: text }, tab);
      },
      { editable, text },
    );
  await click(false);
  await expect.poll(() => excerpts(panelTab)).toEqual(["1"]);
  // It is the text still selected on the page, so the button does not offer it again.
  expect(await offered(panelTab)).toEqual([]);
  await clickPanel(panelTab, "[data-excerpt] button");
  await expect.poll(() => page.evaluate(() => CSS.highlights.get("sidesloth-cite")?.size)).toBe(1);
  await click(true);
  await expect
    .poll(() => panelValues(panelTab, "[data-error]", "data-error"))
    .toEqual(["excerpts-editable"]);
  expect(await excerpts(panelTab)).toEqual(["1"]);
  const waiting = () =>
    panelTab.evaluate(async () =>
      Object.keys(await chrome.storage.session.get(null)).filter((key) =>
        key.startsWith("panel:excerpt:"),
      ),
    );
  await expect.poll(waiting).toEqual([]);
  expect(provider.calls).toHaveLength(0);
});
