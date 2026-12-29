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

type Call = { body: string; finish(content: string): void };

function items({ body }: Call) {
  const content = JSON.parse(body).messages.at(-1).content as string;
  return JSON.parse(content.replace(/^<page>\s*|\s*<\/page>$/g, "")) as {
    id: number;
    text: string;
  }[];
}

function translate(call: Call, prefix = "译文哨兵") {
  call.finish(
    JSON.stringify(
      items(call)
        .reverse()
        .map(({ id, text }) => ({ id, text: prefix + text })),
    ),
  );
}

// Batches can split differently depending on when language detection finishes.
async function answer(provider: { next(): Promise<Call> }, expected: string[], prefix = "译") {
  const sent: string[] = [];
  while (sent.length < expected.length) {
    const call = await provider.next();
    sent.push(...items(call).map(({ text }) => text));
    translate(call, prefix);
  }
  expect(sent.sort()).toEqual([...expected].sort());
}

// Measure the ink inside the closed root, not the empty host or its leading spaces.
async function unreadable(worker: Worker, selector: string) {
  return worker.evaluate(
    async ({ selector, host }) => {
      const [tab] = await chrome.tabs.query({ url: "https://one.test/*" });
      if (!tab?.id) throw Error("No tab");
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [selector, host],
        func: (selector: string, host: string) => {
          function lines(root: Node) {
            const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
              const value = node.nodeValue ?? "";
              if (!value.trim()) continue;
              const range = document.createRange();
              range.setStart(node, value.length - value.trimStart().length);
              range.setEnd(node, value.trimEnd().length);
              return [...range.getClientRects()];
            }
            return [];
          }
          const errors: string[] = [];
          for (const el of document.querySelectorAll(selector)) {
            const source = el.textContent.trim();
            const translated = el.matches(".clamp")
              ? el.nextElementSibling
              : el.querySelector(host);
            const root =
              translated instanceof HTMLElement && translated.matches(host)
                ? chrome.dom.openOrClosedShadowRoot(translated)
                : null;
            if (!translated || !root || root.textContent?.trim() !== `译${source}`) {
              errors.push(`missing or misplaced: ${source}`);
              continue;
            }
            const rects = lines(root);
            const first = rects[0];
            const last = lines(el).at(-1);
            if (
              !first ||
              !last ||
              !translated.checkVisibility({ opacityProperty: true, visibilityProperty: true })
            ) {
              errors.push(`hidden: ${source}`);
              continue;
            }
            if (el.matches(".beside") && !(first.left > last.right && first.top < last.bottom))
              errors.push(`not beside: ${source}`);
            if (el.matches(".below") && first.top < last.bottom)
              errors.push(`not below: ${source}`);
            let left = 0,
              top = 0,
              right = innerWidth,
              bottom = innerHeight;
            for (let p = translated.parentElement; p; p = p.parentElement) {
              const css = getComputedStyle(p);
              const box = p.getBoundingClientRect();
              if (css.overflowX !== "visible" || p.matches(".column")) {
                left = Math.max(left, box.left);
                right = Math.min(right, box.right);
              }
              if (css.overflowY !== "visible") {
                top = Math.max(top, box.top);
                bottom = Math.min(bottom, box.bottom);
              }
            }
            if (
              rects.some(
                (r) =>
                  !r.width ||
                  !r.height ||
                  r.left < left - 1 ||
                  r.right > right + 1 ||
                  r.top < top - 1 ||
                  r.bottom > bottom + 1,
              )
            )
              errors.push(`clipped: ${source}`);
          }
          return errors;
        },
      });
      return result?.result;
    },
    { selector, host },
  );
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
  <p hidden>HiddenTrap</p><p contenteditable>EditorTrap</p><form><p>FormTrap</p><input type=password value="PasswordTrap"><button>Save</button></form>
  <div style="height:3000px"></div><p id="details">Remote paragraph after scrolling.</p></main>`,
  );
  await panelTab.close();
  const original = await page.locator("main").evaluate((e) => e.outerHTML);
  expect(provider.calls).toHaveLength(0);
  await toggle(worker, page);
  await answer(provider, ["Read the guide for {{0}}.", "FormTrap", "Save"], "译文哨兵");
  for (const call of provider.calls)
    expect(call.body).not.toMatch(
      /HiddenTrap|EditorTrap|PasswordTrap|Remote paragraph|one\.test|fetch\(\)/,
    );
  await expect(page.locator(`main > p > ${host}`)).toHaveCount(1);
  await expect(page.locator(`form p > ${host}`)).toHaveCount(1);
  await expect(page.locator(`form button > ${host}`)).toHaveCount(1);
  const requests = provider.calls.length;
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
  expect(JSON.stringify(observed.view)).toContain("Save");
  expect(JSON.stringify([observed.read, observed.view])).not.toContain("译文哨兵");
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(0);
  expect(await page.locator("main").evaluate((e) => e.outerHTML)).toBe(original);
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(3);
  expect(provider.calls).toHaveLength(requests);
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

test("form copy and live feedback translate without reading fields or changing native actions", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<form id="account">
    <h2>Account details</h2><fieldset><legend>Profile</legend>
      <p>Choose a public name.</p>
      <label for="name">Display name</label><input id="name" name="closest" value="ValueTrap" placeholder="HintTrap">
      <label>Private key<input name="childNodes" type="password" value="PasswordTrap">Required</label>
      <button>Save</button><button type="reset">Reset</button>
      <textarea>TextareaTrap</textarea><select><option>OptionTrap</option></select>
      <output>OutputTrap</output><input type="submit" value="SubmitTrap">
      <div contenteditable><div role="status">EditableTrap</div></div>
      <div role="textbox"><span role="alert">TextboxTrap</span></div>
      <div role="searchbox" aria-live="polite">SearchTrap</div>
      <div hidden role="alert">HiddenTrap</div><div translate="no" aria-live="polite">BlockedTrap</div>
      <div role="alert">Account alex@example.com not found</div><div role="status">Checking account</div>
      <div aria-live="polite">Two attempts left</div>
    </fieldset></form>
    <button form="account">Confirm</button><a href="#UrlTrap" aria-label="LabelTrap">Help</a>
    <div role="alert">Network error</div><div role="status">Retry available</div>
    <div aria-live="assertive">Reconnect now</div>`,
  );
  await page.evaluate(() => {
    document.body.dataset.submits = "0";
    document.addEventListener("submit", (event) => {
      event.preventDefault();
      document.body.dataset.submits = String(Number(document.body.dataset.submits) + 1);
    });
  });
  const copy =
    "h2, legend, p, label[for], button, a, fieldset > div:not([hidden],[translate],[contenteditable],[role=textbox],[role=searchbox]), body > div";
  const sources = await page.locator(copy).allTextContents();
  await toggle(worker, page);
  await answer(provider, [...sources, "Private key", "Required"]);
  await expect(page.locator(host)).toHaveCount(sources.length + 2);
  expect(await unreadable(worker, copy)).toEqual([]);
  await expect(page.locator(`label > ${host} + input`)).toHaveCount(1);
  await expect(page.locator(`label > input ~ ${host}`)).toHaveCount(1);
  await expect(
    page.locator(
      `:is(button, a, label, legend, [role=alert], [role=status], [aria-live]) ${host}:not([aria-hidden=true])`,
    ),
  ).toHaveCount(0);
  await expect(page.locator(`button:first-of-type > ${host}`).first()).toHaveCSS(
    "pointer-events",
    "none",
  );
  await page.locator("label[for]").click();
  await expect(page.locator("#name")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("input[type=password]")).toBeFocused();
  await page.keyboard.press("Tab");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute("data-submits", "0");
  await save.click();
  await expect(page.locator("body")).toHaveAttribute("data-submits", "1");
  await page.getByRole("button", { name: "Confirm", exact: true }).press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-submits", "2");
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-submits", "2");
  expect(provider.calls.map((call) => call.body).join("")).not.toContain("Trap");
});

test("only the latest visible feedback receives a translation", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(page, panelTab, `<div role="status">Checking details</div>`, 1);
  await toggle(worker, page);
  const stale = await provider.next();
  expect(items(stale).map((row) => row.text)).toEqual(["Checking details"]);
  await page.locator("[role=status]").evaluate((el) => {
    el.textContent = "Please wait";
    const removed = document.createElement("div");
    removed.setAttribute("role", "alert");
    removed.textContent = "Removed message";
    el.after(removed);
    requestAnimationFrame(() => {
      el.textContent = "Account ready";
      removed.remove();
    });
  });
  translate(stale);
  await answer(provider, ["Account ready"]);
  const status = page.locator("[role=status]");
  await expect(status.locator(host)).toHaveCount(1);
  expect(await unreadable(worker, "[role=status]")).toEqual([]);
  await status.evaluate((el) => {
    el.setAttribute("aria-live", "assertive");
    const next = document.createElement("div");
    next.setAttribute("role", "alert");
    next.textContent = "Review account";
    el.after(next);
  });
  await answer(provider, ["Review account"]);
  await expect(page.locator(host)).toHaveCount(2);
  await expect(status).toHaveAttribute("aria-live", "assertive");
  expect(provider.calls).toHaveLength(3);
});

test("two batches of unchanged names clear the wait prompt without stopping prose or poisoning its cache", async ({
  page,
  panelTab,
  provider,
}) => {
  const names = Array.from({ length: 12 }, (_, i) => `Atlas ${i}`);
  const worker = await prepare(
    page,
    panelTab,
    `<style>h3{margin:0}</style>${names.map((name) => `<h3>${name}</h3>`).join("")}`,
    1,
  );
  await toggle(worker, page);
  const notice = page.locator("[data-translation-notice]");
  await expect(notice).toHaveCount(1);
  await answer(provider, names, "");
  await expect(notice).toHaveCount(0);
  await expect(page.locator(host)).toHaveCount(0);
  const count = provider.calls.length;
  expect(count).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => {
    const p = document.createElement("p");
    p.textContent = "A comparison of reasoning models.";
    document.body.prepend(p);
  });
  await answer(provider, ["A comparison of reasoning models."]);
  await expect(page.locator(`p > ${host}`)).toHaveCount(1);
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(0);
  await toggle(worker, page);
  await expect(page.locator(`p > ${host}`)).toHaveCount(1);
  await page
    .locator("h3")
    .first()
    .evaluate((heading) => {
      const p = document.createElement("p");
      p.textContent = heading.textContent;
      heading.replaceWith(p);
    });
  await answer(provider, ["Atlas 0"]);
  await expect(page.locator(`p > ${host}`)).toHaveCount(2);
  expect(await unreadable(worker, "p")).toEqual([]);
  expect(provider.calls).toHaveLength(count + 2);
});

for (const tag of ["p", "h3"]) {
  const problem = tag === "p" ? "echoed prose" : "duplicate IDs for unchanged names";
  test(`two batches of ${problem} stop translation`, async ({ page, panelTab, provider }) => {
    const rows = Array.from(
      { length: 13 },
      (_, i) => `<${tag} style="margin:0">Atlas ${i}</${tag}>`,
    );
    const worker = await prepare(page, panelTab, rows.join(""), 1);
    await toggle(worker, page);
    for (let batch = 0; batch < 2; batch++) {
      const call = await provider.next();
      const input = items(call);
      call.finish(JSON.stringify(tag === "p" ? input : [...input, ...input]));
    }
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ url: "https://one.test/*" });
          if (!tab?.id) throw Error("No tab");
          const [notice] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
              const el = document.querySelector<HTMLElement>("[data-translation-notice]");
              const root = el && chrome.dom.openOrClosedShadowRoot(el);
              return (
                root?.querySelector("[role=status]")?.textContent ===
                chrome.i18n.getMessage("translate_failed")
              );
            },
          });
          return notice?.result;
        }),
      )
      .toBe(true);
    expect(provider.calls).toHaveLength(2);
    await expect(page.locator(host)).toHaveCount(0);
  });
}

test("the evaluation directory translates only exposed items, once per distinct source", async ({
  page,
  panelTab,
  provider,
}) => {
  await page.setViewportSize({ width: 1908, height: 958 });
  const nav = ["Models", "Images", "Video", "Audio", "Benchmarks", "Pricing", "Reports", "About"];
  const filters = Array.from({ length: 24 }, (_, i) => (i ? `Skill ${i}` : "Reasoning"));
  const tags = ["Math", "Code", "Vision", "Tools", "Safety", "Chat", "Logic"];
  const cards = Array.from(
    { length: 47 },
    (_, i) => `
    <a class="card" href="#eval-${i}">
      <h3>Eval ${i}</h3>
      <p class="clamp">Evaluation ${i} measures how well language models follow instructions and solve challenging problems across several tasks in realistic settings.</p>
      <div class="tags">${tags
        .slice(0, i < 10 ? 7 : 6)
        .map((tag) => `<span class="tag">${tag}</span>`)
        .join("")}</div>
    </a>`,
  );
  const header = `<header>
    <nav>${nav.map((name) => `<a tabindex="0" href="#home">${name}</a>`).join("")}<button>More</button></nav>
    <menu hidden><li role="menuitem">Developer resources</li></menu>
    <a id="custom" href="#build"><svg width="16" height="16"></svg>Build Custom Evals</a>
    <div id="scroll"><div role="toolbar">${filters.map((name) => `<button><span><span>${name}</span></span></button>`).join("")}</div></div>
  </header>`;
  const worker = await prepare(
    page,
    panelTab,
    `<style>
    body {margin:0;font:14px/20px Arial} section {height:100vh} header {height:180px}
    nav, #custom, .tags, [role=toolbar] {display:flex;align-items:center}
    nav, .tags {gap:12px} menu {margin:0} #scroll {width:1080px;overflow:auto}
    [role=toolbar] {width:max-content} #scroll button {width:180px;height:42px}
    main {display:grid;grid-template-columns:repeat(4,1fr);grid-auto-rows:240px;gap:8px}
    .card {display:flex;flex-direction:column;padding:8px;background:#fafafa}
    h3, p {margin:4px 0} .clamp {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
    .tags {flex-wrap:wrap;font-size:12px}
    </style>${Array.from({ length: 4 }, (_, i) => `<section id="s${i}">${i ? "" : header}<main>${cards.slice(i * 12, i * 12 + 12).join("")}</main></section>`).join("")}`,
  );
  await page.locator("nav button").evaluate((button) => {
    button.addEventListener("click", () =>
      document.querySelector("menu")?.removeAttribute("hidden"),
    );
  });
  const seen = new Set<string>();
  let positions = 0;
  async function check(selector: string) {
    const sources = await page.locator(selector).allTextContents();
    const fresh = [...new Set(sources)].filter((text) => !seen.has(text));
    for (const text of fresh) seen.add(text);
    positions += sources.length;
    await answer(provider, fresh);
    await expect(page.locator(host)).toHaveCount(positions);
    expect(await unreadable(worker, selector)).toEqual([]);
    expect(provider.calls.flatMap(items)).toHaveLength(seen.size);
  }
  const card = (i: number) => `#s${i} .card :is(h3,p,.tag)`;
  await toggle(worker, page);
  await check(`nav > :is(a,button), #custom, #scroll button:nth-child(-n+6), ${card(0)}`);
  await page.getByRole("button", { name: "More" }).click();
  await check("[role=menuitem]");
  for (let i = 6; i < 24; i += 6) {
    await page.locator("#scroll").evaluate((el, x) => el.scrollTo(x, 0), i * 180);
    await check(`#scroll button:nth-child(n+${i + 1}):nth-child(-n+${i + 6})`);
  }
  for (let i = 1; i < 4; i++) {
    await page.locator(`#s${i}`).evaluate((el) => el.scrollIntoView());
    await check(card(i));
  }
  expect(positions).toBe(9 + 1 + 24 + 47 + 47 + 292 + 1); // plus the expanded menu item
  await expect(page.locator(`.card > p + ${host} + .tags`)).toHaveCount(47);
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(0);
});

test("translations stay in their column and short labels stay beside their text", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<main style="width:320px;font:11px Arial">
      <div style="display:grid;grid-template-columns:1fr 1fr"><span class="column beside">Left column</span><span class="column beside">Right column</span></div>
      <div style="display:flex"><span class="column beside">Article title</span><button><span><span class="beside">Save</span></span></button></div>
      <div><span class="beside">Reading time</span></div>
      <h2 class="beside">Summary</h2>
      <h2 class="below"><span>How to compare the results of several evaluations</span></h2>
    </main>`,
  );
  await toggle(worker, page);
  const labels = ".beside,.below";
  await answer(provider, await page.locator(labels).allTextContents());
  await expect(page.locator(host)).toHaveCount(7);
  expect(await unreadable(worker, labels)).toEqual([]);
  await expect(page.locator(`button > span > span > ${host}`)).toHaveCount(1);
  await page.getByRole("button", { name: "Save", exact: true }).click();
});

test("clamped summaries follow the original paragraph and disappear when it is replaced or removed", async ({
  page,
  panelTab,
  provider,
}) => {
  const worker = await prepare(
    page,
    panelTab,
    `<style>
    a {display:flex;flex-direction:column;width:300px}
    p {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
    </style><a href="#first"><p class="clamp">Short introduction</p></a><a href="#next"></a>`,
    1,
  );
  await toggle(worker, page);
  await answer(provider, ["Short introduction"]);
  await expect(page.locator(`a:first-of-type > p + ${host}`)).toHaveCount(1);
  await page.locator("p").evaluate((p) => document.querySelector("a:last-of-type")?.append(p));
  await expect(page.locator(`a:last-of-type > p + ${host}`)).toHaveCount(1);
  await expect(page.locator(host)).toHaveCount(1);
  await page.locator("p").evaluate((p) => {
    p.textContent = "Old card";
  });
  const stale = await provider.next();
  expect(items(stale).map((row) => row.text)).toEqual(["Old card"]);
  await page.locator("p").evaluate((p) => {
    const next = p.cloneNode();
    next.textContent = "New card";
    p.replaceWith(next);
  });
  translate(stale);
  await answer(provider, ["New card"]);
  await expect(page.locator(`p + ${host}`)).toHaveCount(1);
  expect(await unreadable(worker, "p")).toEqual([]);
  await page.locator("p").evaluate((p) => p.remove());
  await expect(page.locator(host)).toHaveCount(0);
  expect(provider.calls).toHaveLength(3);
});

test("narrow flex text stays separate around a working button without widening the page", async ({
  page,
  panelTab,
  provider,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const worker = await prepare(
    page,
    panelTab,
    `<div style="display:flex;align-items:center;font:12px Arial">Showing results<button>Filter</button>By skill</div>`,
  );
  const button = page.getByRole("button", { name: "Filter", exact: true });
  await button.evaluate((el) =>
    el.addEventListener("click", () => el.setAttribute("aria-pressed", "true")),
  );
  await toggle(worker, page);
  await answer(provider, ["Showing results", "Filter", "By skill"]);
  await expect(page.locator(host)).toHaveCount(3);
  expect(
    await page
      .locator(`div > ${host}`)
      .evaluateAll((els) => els.map((el) => el.previousSibling?.textContent)),
  ).toEqual(["Showing results", "By skill"]);
  expect(await unreadable(worker, "button")).toEqual([]);
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("a truncated label uses its button, and a clipped button retries only after widening", async ({
  page,
  panelTab,
  provider,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const worker = await prepare(
    page,
    panelTab,
    `<style>
    button {text-align:left;white-space:nowrap;font:14px Arial}
    span.truncated {display:inline-block;vertical-align:middle;width:70px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #fixed {width:62px;overflow:hidden;height:28px}
  </style><button><span class="truncated">Reasoning</span></button><button id="fixed">Submit</button>`,
  );
  await toggle(worker, page);
  await answer(provider, ["Reasoning", "Submit"]);
  await expect(page.locator(`.truncated + ${host}`)).toHaveCount(1);
  await expect(page.locator(`#fixed ${host}`)).toHaveCount(0);
  await page.locator("#fixed").evaluate((el) => {
    el.style.width = "165px";
  });
  await expect(page.locator(`#fixed ${host}`)).toHaveCount(1);
  expect(await unreadable(worker, "button")).toEqual([]);
  expect(provider.calls.flatMap(items)).toHaveLength(2);
});

test("reordering 172 grid labels keeps each translation with its source without sending it twice", async ({
  page,
  panelTab,
  provider,
}) => {
  const labels = Array.from({ length: 172 }, (_, i) => `<span class="cell">Tag ${i % 8}</span>`);
  const worker = await prepare(
    page,
    panelTab,
    `<div style="display:grid;grid-template-columns:repeat(10,1fr);font:12px/24px Arial">${labels.join("")}</div>`,
  );
  await toggle(worker, page);
  await answer(provider, [...new Set(await page.locator(".cell").allTextContents())]);
  await expect(page.locator(host)).toHaveCount(172);
  await page.locator("div").evaluate((grid) => {
    grid.replaceChildren(...[...grid.children].reverse());
    const marker = document.createElement("p");
    marker.textContent = "Grid updated";
    grid.after(marker);
  });
  await answer(provider, ["Grid updated"]);
  await expect(page.locator(host)).toHaveCount(173);
  expect(await unreadable(worker, ".cell")).toEqual([]);
  expect(provider.calls.flatMap(items)).toHaveLength(9);
  await toggle(worker, page);
  await expect(page.locator(host)).toHaveCount(0);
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
