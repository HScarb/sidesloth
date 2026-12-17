import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";

declare const chrome: typeof browser;

type PanelQuery = "idle-button" | "outline-count" | "doc-state" | "located" | "click-read";

/** Reads or clicks in the real side panel from the helper tab (extension pages cannot eval). */
function inPanel(helper: Page, query: PanelQuery) {
  return helper.evaluate((what) => {
    const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    if (!doc) return null;
    if (what === "idle-button") return Boolean(doc.querySelector("[data-doc=idle] button"));
    if (what === "outline-count") return doc.querySelectorAll("[data-outline] button").length;
    if (what === "doc-state")
      return doc.querySelector("[data-doc]")?.getAttribute("data-doc") ?? null;
    if (what === "located") {
      return doc.querySelector("[data-fallback]")?.getAttribute("data-fallback") ?? null;
    }
    doc.querySelector<HTMLButtonElement>("[data-doc=idle] button")?.click();
    return null;
  }, query);
}

async function readFixture(
  fixture: Page,
  helper: Page,
  triggerAction: (page: Page) => Promise<void>,
) {
  await fixture.goto("https://fixture.test/zh-long-article");
  await fixture.bringToFront();
  await triggerAction(fixture);
  await expect.poll(() => inPanel(helper, "idle-button")).toBe(true);
  await inPanel(helper, "click-read");
  await expect.poll(() => inPanel(helper, "outline-count")).toBeGreaterThan(10);
}

function pickSection(helper: Page, title: string) {
  return helper.evaluate((wanted) => {
    const [view] = chrome.extension.getViews().filter((candidate) => candidate !== window);
    const doc = view && "document" in view ? (view.document as Document) : null;
    const button = [
      ...(doc?.querySelectorAll<HTMLButtonElement>("[data-outline] button") ?? []),
    ].find((candidate) => candidate.textContent === wanted);
    if (!button) throw new Error(`Missing outline entry ${wanted}`);
    button.click();
  }, title);
}

const highlighted = (page: Page) =>
  page.evaluate(() => {
    const entry = CSS.highlights.get("sidesloth-cite");
    return entry ? [...entry].map((range) => (range as Range).toString()) : null;
  });

const located = (helper: Page) => inPanel(helper, "located");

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
        Reflect.set(
          globalThis,
          "handlerSeen",
          Reflect.get(globalThis, Symbol.for("sidesloth.highlight")),
        );
        return true;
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
  await expect.poll(() => inPanel(panelTab, "doc-state")).toBe("ready");
  await expect.poll(() => inPanel(panelTab, "outline-count")).toBeGreaterThan(10);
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
  await panelTab.evaluate(() => {
    for (const view of chrome.extension.getViews()) {
      if (view !== window) (view as unknown as { close(): void }).close();
    }
  });
  await panelTab.close();
  await expect.poll(() => highlighted(fixture)).toBeNull();
});
