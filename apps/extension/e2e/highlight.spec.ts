import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { clickPanel, closePanel, openPageDetails, panelValues } from "./panel";

declare const chrome: typeof browser;

const outlineCount = async (helper: Page) =>
  (await panelValues(helper, "[data-outline] button")).length;

async function readFixture(
  fixture: Page,
  helper: Page,
  triggerAction: (page: Page) => Promise<void>,
) {
  await fixture.goto("https://fixture.test/zh-long-article");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await openPageDetails(helper);
  await clickPanel(helper, "[data-doc=idle] button");
  await expect.poll(() => outlineCount(helper)).toBeGreaterThan(10);
}

async function pickSection(helper: Page, title: string) {
  await openPageDetails(helper);
  await clickPanel(helper, "[data-outline] button", title);
}

const highlighted = (page: Page) =>
  page.evaluate(() => {
    const entry = CSS.highlights.get("sidesloth-cite");
    return entry ? [...entry].map((range) => (range as Range).toString()) : null;
  });

const located = async (helper: Page) =>
  (await panelValues(helper, "[data-fallback]", "data-fallback"))[0] ?? null;

test("clicking a section highlights it without touching the page DOM, and again replaces it", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await readFixture(fixture, panelTab, triggerAction);
  const before = await fixture.evaluate(() => document.documentElement.outerHTML);
  await pickSection(panelTab, "二、第一年：翻新馆舍与清点家底");
  await expect.poll(() => highlighted(fixture)).toHaveLength(1);
  const [first] = (await highlighted(fixture)) ?? [];
  expect(first).toContain("二〇二三年四月");
  expect(first).toContain("标签粘贴和数据迁移");
  await pickSection(panelTab, "六、走过的弯路");
  await expect.poll(async () => (await highlighted(fixture))?.[0]).toContain("自助借还机");
  expect(await highlighted(fixture)).toHaveLength(1);
  expect(await fixture.evaluate(() => document.documentElement.outerHTML)).toBe(before);
  expect(await located(panelTab)).toBeNull();

  const handlers = await panelTab.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://fixture.test/*" });
    if (!tab?.id) throw new Error("Missing target");
    const target = { tabId: tab.id };
    const [first] = await chrome.scripting.executeScript({
      target,
      func: () => {
        const handler = Reflect.get(globalThis, Symbol.for("sidesloth.highlight"));
        Reflect.set(globalThis, "handlerSeen", handler);
        return Boolean(handler);
      },
    });
    await chrome.scripting.executeScript({ target, files: ["/highlight.js"] });
    const [same] = await chrome.scripting.executeScript({
      target,
      func: () =>
        Reflect.get(globalThis, "handlerSeen") ===
        Reflect.get(globalThis, Symbol.for("sidesloth.highlight")),
    });
    return { first: first?.result, same: same?.result };
  });
  expect(handlers).toEqual({ first: true, same: true });
});

test("a passage that moved, repeats or belongs to a reloaded page is reported, not guessed", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await readFixture(fixture, panelTab, triggerAction);
  await fixture.evaluate(() => {
    const section = (prefix: string) => {
      const heading = [...document.querySelectorAll("h2")].find((h) =>
        h.textContent?.startsWith(prefix),
      );
      const nodes: Element[] = [];
      for (let node: Element | null = heading ?? null; node; node = node.nextElementSibling) {
        if (node !== heading && node.localName === "h2") break;
        nodes.push(node);
      }
      return nodes;
    };
    for (const node of section("三、")) node.remove();
    const copy = document.createElement("div");
    for (const node of section("五、")) copy.append(node.cloneNode(true));
    document.body.append(copy);
  });
  await pickSection(panelTab, "三、第二年：把地方文献搬上网");
  await expect.poll(() => located(panelTab)).toBe("not-found");
  await pickSection(panelTab, "五、数据说话：借阅量与读者结构的变化");
  await expect.poll(() => located(panelTab)).toBe("ambiguous");
  expect(await highlighted(fixture)).toBeNull();

  await fixture.reload();
  await triggerAction(fixture);
  // The snapshot survives a same-URL reload; the outline returns once access is re-checked.
  await openPageDetails(panelTab);
  await expect.poll(() => outlineCount(panelTab)).toBeGreaterThan(10);
  await pickSection(panelTab, "六、走过的弯路");
  await expect.poll(() => located(panelTab)).toBe("content-changed");
  expect(await highlighted(fixture)).toBeNull();
});

test("closing the side panel clears the highlight", async ({
  page: fixture,
  panelTab,
  triggerAction,
}) => {
  await readFixture(fixture, panelTab, triggerAction);
  await pickSection(panelTab, "六、走过的弯路");
  await expect.poll(() => highlighted(fixture)).toHaveLength(1);
  await closePanel(panelTab);
  await expect.poll(() => highlighted(fixture)).toBeNull();
});
