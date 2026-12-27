import { createServer } from "node:http";
import { expect, type Page, type Worker } from "@playwright/test";
import type { browser } from "wxt/browser";
import { PROVIDER_ID, providerSettings, storeModels } from "./models";
import { clickPanel, panelValues } from "./panel";
import { test } from "./provider";

declare const chrome: typeof browser;
const host = "[data-sidesloth-translation]";

// Playwright can't click browser chrome. Deliver the native menu event to the actual worker.
async function toggle(worker: Worker, page: Page, pageUrl = page.url()) {
  await worker.evaluate(
    async ({ url, pageUrl }) => {
      const tab = (await chrome.tabs.query({})).find((item) => item.url === url);
      if (!tab?.id) throw new Error("Missing translation tab");
      const menu = chrome.contextMenus.onClicked as unknown as {
        dispatch(info: object, tab: unknown): void;
      };
      menu.dispatch(
        { menuItemId: "translate-page", frameId: 0, pageUrl },
        { ...tab, url: pageUrl },
      );
    },
    { url: page.url(), pageUrl },
  );
}

async function prepare(page: Page, panel: Page, html: string, concurrency = 2) {
  await panel.evaluate(
    (concurrency) =>
      chrome.storage.local.set({
        "translation-settings": { model: "follow", language: "zh-CN", concurrency },
      }),
    concurrency,
  );
  await page.goto("https://one.test/");
  await page.setContent(html);
  await page.bringToFront();
  const worker = page.context().serviceWorkers()[0];
  if (!worker) throw new Error("No extension worker");
  return worker;
}

function translate(
  { body, finish }: { body: string; finish(content: string): void },
  prefix = "译文哨兵",
) {
  const content = JSON.parse(body).messages.at(-1).content as string;
  const items = JSON.parse(content.replace(/^<page>\s*|\s*<\/page>$/g, "")) as {
    id: number;
    text: string;
  }[];
  finish(JSON.stringify(items.reverse().map(({ id, text }) => ({ id, text: prefix + text }))));
}

test("a protected store page explains the restriction without sending any text", async ({
  page,
  panelTab,
  provider,
  extensionId,
}) => {
  const url = "https://chrome.google.com/webstore/devconsole/register?hl=en";
  const worker = await prepare(page, panelTab, "<p>Register a developer account.</p>");
  await panelTab.evaluate(() => chrome.storage.local.set({ preferences: { uiLanguage: "zh-CN" } }));
  await panelTab.close();
  // Chromium detaches automation on the store. Deliver its click data without visiting Google.
  const opened = page.context().waitForEvent("page", { timeout: 5000 });
  await toggle(worker, page, url);
  const notice = await opened;
  await expect(notice).toHaveURL(`chrome-extension://${extensionId}/translation-notice.html`);
  await expect(notice.getByRole("heading")).toHaveText("此页无法使用双语翻译");
  await expect(notice.getByText(/浏览器自带的翻译/)).toBeVisible();
  const closed = notice.waitForEvent("close");
  await notice.getByRole("button", { name: "关闭" }).click();
  await closed;
  await expect(page).toHaveURL("https://one.test/");
  expect(provider.calls).toHaveLength(0);
});

test("right-click translates visible prose without a panel; repeated toggles restore and reuse it", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<main><p>Read the <a href="#details">guide</a> for <code>fetch()</code>.</p>
  <p hidden>HiddenTrap</p><p contenteditable>EditorTrap</p><form><p>FormTrap</p><input type=password value="PasswordTrap"></form>
  <div style="height:3000px"></div><p id="details">Remote paragraph after scrolling.</p></main>`,
  );
  await panelTab.close();
  const original = await page.locator("main").evaluate((e) => e.outerHTML);
  expect(provider.calls).toHaveLength(0);
  await toggle(worker, page);
  const first = await provider.next();
  expect(first.body).toContain("guide");
  expect(first.body).not.toMatch(/Trap|Remote paragraph|one\.test|fetch\(\)/);
  translate(first);
  await expect(page.locator(host)).toHaveCount(1);
  const observed = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://one.test/*" });
    if (!tab?.id) throw Error("No tab");
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, files: ["/actor.js"] });
    const [read] = await chrome.scripting.executeScript({ target, files: ["/reader.js"] });
    const [view] = await chrome.scripting.executeScript({
      target,
      func: async () => {
        const span = document.querySelector<HTMLElement>("[data-sidesloth-translation]");
        if (!span) throw Error("No translation");
        const dom = Reflect.get(chrome, "dom");
        const actor = Reflect.get(globalThis, Symbol.for("sidesloth.actor"));
        return {
          text: dom.openOrClosedShadowRoot(span)?.textContent,
          view: await actor({ type: "view", letter: "a" }),
        };
      },
    });
    return { read: read?.result, ...view?.result };
  });
  expect(observed.text).toContain("译文哨兵");
  expect(observed.text).toContain("fetch()");
  expect(JSON.stringify([observed.read, observed.view])).not.toContain("译文哨兵");
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(0);
  expect(await page.locator("main").evaluate((e) => e.outerHTML)).toBe(original);
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(1);
  expect(provider.calls).toHaveLength(1);
  await page.getByRole("link").click();
  const next = await provider.next();
  expect(next.body).toContain("Remote paragraph");
  await toggle(worker, page);
  await expect.poll(next.closed).toBe(true);
  await expect(page.locator(host)).toHaveCount(0);
});

test("replacing a paragraph rejects a late result and a route change stops the session", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(page, panelTab, "<p>First revision of this post.</p>", 1);
  await toggle(worker, page);
  const before = await provider.next();
  await page.locator("p").evaluate((p) => {
    p.textContent = "Revised post with an important change.";
  });
  translate(before);
  const after = await provider.next();
  expect(after.body).toContain("Revised post");
  await expect(page.locator(host)).toHaveCount(0);
  translate(after);
  await expect(page.locator(host)).toHaveCount(1);
  await page.evaluate(() => history.pushState(null, "", "/another"));
  await expect(page.locator(host)).toHaveCount(0);
  await expect(page.locator("p")).toHaveText("Revised post with an important change.");
});

test("a missing pinned model never sends the page to the default provider", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    "<p>Only the selected provider should receive this.</p>",
  );
  await panelTab.evaluate(
    (provider) =>
      chrome.storage.local.set({
        "translation-settings": {
          model: { provider, model: "removed" },
          language: "zh-CN",
          concurrency: 2,
        },
      }),
    PROVIDER_ID,
  );
  await toggle(worker, page);
  await expect(page.locator("[data-translation-notice]")).toHaveCount(1);
  expect(provider.calls).toHaveLength(0);
});

test("a pinned translator and the default summarizer use distinct destinations", async ({
  context,
  page,
  panelTab,
  provider,
  triggerAction,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    "<article><p>Photographs of the evening sky are on display in the city library.</p></article>",
  );
  const requests: string[] = [];
  const translator = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push(body);
      const content = JSON.stringify([{ id: 0, text: "图书馆译文哨兵" }]);
      const choices = [{ index: 0, delta: { content }, finish_reason: "stop" }];
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    translator.once("error", reject);
    translator.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = translator.address();
    if (!address || typeof address === "string") throw Error("No address");
    const origin = `http://127.0.0.1:${address.port}`;
    await context.route(`${origin}/**`, (route) => route.continue());
    const id = "e2e-translator";
    const settings = providerSettings({ endpoints: { chat: provider.baseURL } });
    const [second] = providerSettings({
      endpoints: { chat: `${origin}/v1` },
      models: [{ id: "fast/translation" }],
    }).providers;
    if (!second) throw Error("Missing model");
    settings.providers.push({ ...second, id, name: "Translator" });
    await storeModels(panelTab, settings);
    await panelTab.evaluate(
      (provider) =>
        chrome.storage.local.set({
          "translation-settings": {
            model: { provider, model: "fast/translation" },
            language: "zh-CN",
            concurrency: 2,
          },
        }),
      id,
    );
    await toggle(worker, page);
    await expect(page.locator(host)).toHaveCount(1);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0] ?? "{}").model).toBe("fast/translation");
    expect(provider.calls).toHaveLength(0);
    await triggerAction(page);
    await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
    await clickPanel(panelTab, "[data-summarize]");
    const summary = await provider.next();
    expect(summary.model).toBe("main-model");
    expect(summary.body).toContain("evening sky");
    expect(summary.body).not.toContain("图书馆译文哨兵");
    summary.finish("Library exhibition");
    // Changing the address on an existing provider must not redirect a running page.
    settings.providers[1] = { ...second, id, endpoints: { chat: provider.baseURL } };
    await storeModels(panelTab, settings);
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.textContent = "Text for the previous recipient only.";
      document.body.prepend(p);
    });
    await expect(page.locator("[data-translation-notice]")).toHaveCount(1);
    expect(provider.calls).toHaveLength(1);
    expect(requests).toHaveLength(1);
    await toggle(worker, page);
    await expect(page.locator(host)).toHaveCount(0);
  } finally {
    translator.closeAllConnections();
    await new Promise<void>((resolve) => translator.close(() => resolve()));
  }
});

test("the live limit is shared across windows and revoked access clears both pages", async ({
  page,
  context,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    "<p>This article holds the first translation slot.</p>",
    1,
  );
  await toggle(worker, page);
  const first = await provider.next();
  const opened = context.waitForEvent("page");
  await worker.evaluate(() => chrome.windows.create({ url: "https://two.test/" }));
  const other = await opened;
  await other.waitForURL("https://two.test/");
  await other.setContent("<p>The second article waits for a slot.</p>");
  await toggle(worker, other);
  await expect(other.locator("[data-translation-notice]")).toHaveCount(1);
  expect(provider.calls).toHaveLength(1);
  await panelTab.evaluate(() =>
    chrome.storage.local.set({
      "translation-settings": { model: "follow", language: "zh-CN", concurrency: 7 },
    }),
  );
  const second = await provider.next();
  expect(second.body).toContain("second article");
  translate(first);
  await expect(page.locator(host)).toHaveCount(1);
  await worker.evaluate(() => {
    const revoke = chrome.permissions.onRemoved as unknown as { dispatch(info: object): void };
    revoke.dispatch({ origins: ["<all_urls>"] });
  });
  await expect.poll(second.closed).toBe(true);
  await expect(page.locator(host)).toHaveCount(0);
  await expect(other.locator(host)).toHaveCount(0);
});

test("direct text below a tall article is not sent before scrolling", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<article>Visible introduction.<section style="height:3000px"></section>Unseen conclusion.</article>`,
  );
  await toggle(worker, page);
  const first = await provider.next();
  expect(first.body).toContain("Visible introduction");
  expect(first.body).not.toContain("Unseen conclusion");
  translate(first);
  await expect(page.locator(host)).toHaveCount(1);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const second = await provider.next();
  expect(second.body).toContain("Unseen conclusion");
  translate(second);
  await expect(page.locator(host)).toHaveCount(2);
});

test("translations stay in their column and short labels stay beside their text", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<main style="width:320px">
      <div style="display:grid;grid-template-columns:1fr 1fr"><span id="left">Left column</span><span id="right">Right column</span></div>
      <div style="display:flex"><span id="title">Article title</span><button>Save</button></div>
      <div><span id="label">Reading time</span></div>
      <h2>Summary</h2>
    </main>`,
  );
  await toggle(worker, page);
  const call = await provider.next();
  expect(call.body).not.toContain("Left columnRight column");
  translate(call);
  await expect(page.locator(host)).toHaveCount(5);
  for (const selector of ["#left", "#right", "#title", "#label", "h2"]) {
    const box = await page.locator(selector).evaluate((el, host) => {
      const translated = el.querySelector(host);
      if (!el.firstChild || !translated) throw Error(`Missing text in ${el.id || el.localName}`);
      const range = document.createRange();
      range.selectNodeContents(el.firstChild);
      const original = range.getBoundingClientRect();
      const translation = translated.getBoundingClientRect();
      const container = el.getBoundingClientRect();
      return {
        below: translation.top >= original.bottom,
        beside: translation.left > original.right && translation.top < original.bottom,
        inside: translation.left >= container.left && translation.right <= container.right + 1,
      };
    }, host);
    expect(box.inside, selector).toBe(true);
    expect(selector === "#label" ? box.beside : box.below, selector).toBe(true);
  }
  await page.getByRole("button", { name: "Save" }).click();
});

test("a narrow scrolling grid does not send a distant column or widen for a long translation", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<div style="display:grid;width:160px;overflow:auto;grid-template-columns:160px 160px">
      <span>Current column</span><span>Distant column</span></div>`,
  );
  await toggle(worker, page);
  const first = await provider.next();
  expect(first.body).toContain("Current column");
  expect(first.body).not.toContain("Distant column");
  translate(first, "abcdefgh".repeat(20));
  await expect(page.locator(host)).toHaveCount(1);
  const grid = page.locator("div");
  expect(await grid.evaluate((el) => el.scrollWidth)).toBe(320);
  await grid.evaluate((el) => el.scrollTo(160, 0));
  const second = await provider.next();
  expect(second.body).toContain("Distant column");
  translate(second);
  await expect(page.locator(host)).toHaveCount(2);
});

test("translation color follows the local background without retranslating", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<style>main { background:white; color:#111 } .dark { background:#111; color:white }
      p > span { position:absolute; color:red !important }</style>
    <main><p>Local theme</p><section class="dark"><p>Local theme</p></section></main>`,
  );
  await toggle(worker, page);
  translate(await provider.next());
  const light = page.locator(`main > p > ${host}`);
  const dark = page.locator(`section p > ${host}`);
  await expect(light).toHaveCSS("color", "rgb(15, 118, 110)");
  await expect(dark).toHaveCSS("color", "rgb(94, 234, 212)");
  await expect(light).toHaveCSS("position", "static");
  await page.locator("section").evaluate((el) => el.classList.remove("dark"));
  await expect(dark).toHaveCSS("color", "rgb(15, 118, 110)");
  expect(provider.calls).toHaveLength(1);
});

test("a regular HTTP article also translates without relying on secure-context APIs", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(page, panelTab, "<p>First</p>");
  await page.route("http://article.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Public HTTP content to translate.</p>" }),
  );
  await page.goto("http://article.test/");
  await toggle(worker, page);
  const call = await provider.next();
  expect(call.body).toContain("Public HTTP");
  translate(call);
  await expect(page.locator(host)).toHaveCount(1);
});

test("hidden inline labels and clipped content never leave a visible paragraph", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<p>Read this paragraph.
    <span style="position:absolute;left:-9999px">OffscreenTrap</span>
    <span style="clip-path:inset(100%)">ClippedTrap</span>
    <span style="overflow:hidden;display:inline-block;width:0;height:0">ZeroSizeTrap</span></p>`,
  );
  await toggle(worker, page);
  const call = await provider.next();
  expect(call.body).toContain("Read this paragraph.");
  expect(call.body).not.toContain("Trap");
  translate(call);
  await expect(page.locator(host)).toHaveCount(1);
});

test("a hash route does not authorize reading another message", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(page, panelTab, "<p>The first message.</p>");
  await page.evaluate(() => history.replaceState(null, "", "#inbox/thread1"));
  await toggle(worker, page);
  translate(await provider.next());
  await expect(page.locator(host)).toHaveCount(1);
  await page.evaluate(() => {
    history.pushState(null, "", "#inbox/thread2");
    const next = document.createElement("p");
    next.textContent = "A different private message.";
    document.body.append(next);
  });
  await expect(page.locator(host)).toHaveCount(0);
  expect(provider.calls).toHaveLength(1);
});

test("an interrupted worker never repeats a paid translation", async ({
  page,
  context,
  panelTab,
  provider,
}) => {
  const worker = await prepare(page, panelTab, "<p>Never replay a request after interruption.</p>");
  await toggle(worker, page);
  const call = await provider.next();
  const session = await context.newCDPSession(page);
  try {
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.stopAllWorkers");
  } finally {
    await session.detach();
  }
  await expect.poll(call.closed).toBe(true);
  await expect(page.locator("[data-translation-notice]")).toHaveCount(1);
  await expect(page.locator(host)).toHaveCount(0);
  expect(provider.calls).toHaveLength(1);
});
