import { expect } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { PROVIDER_ID, providerSettings, storeModels } from "./models";
import { clickPanel, panelValues } from "./panel";
import { test as providerTest } from "./provider";

declare const chrome: typeof browser;

const KEY = "sk-test-E2Eunique7c41";

test("adding a key before its endpoint saves it without testing or showing it again", async ({
  context,
  extensionId,
}) => {
  const sent: string[] = [];
  context.on("request", (request) => {
    if (request.url().includes("provider.test")) sent.push(request.url());
  });
  const logs: string[] = [];
  const options = await context.newPage();
  options.on("console", (message) => logs.push(message.text()));
  await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
  await options.locator("[data-add-provider]").first().click();
  await options.getByLabel("Provider name").fill("One");
  await options.getByRole("button", { name: "Add API key" }).click();
  await options.locator('input[type="password"]').fill(KEY);
  await options.locator("[data-add-key]").click();
  await options.getByLabel("API address").fill("https://one.provider.test/v1");
  await options.locator("[data-save]").click();
  await expect(options.locator("[data-savebar]")).toHaveCount(0);

  const stored = await options.evaluate(() => chrome.storage.local.get("providers"));
  expect(stored).toMatchObject({
    providers: {
      version: 2,
      providers: [
        {
          name: "One",
          endpoints: { chat: "https://one.provider.test/v1" },
          keys: [{ key: KEY, enabled: true }],
        },
      ],
    },
  });
  await options.reload();
  await expect(options.locator(".pitem")).toHaveCount(1);
  expect(await options.content()).not.toContain(KEY);
  expect(await options.content()).toContain(KEY.slice(-4));
  expect(sent).toEqual([]);
  expect(logs.join("\n")).not.toContain(KEY);
});

test("the models page keeps key tails, addresses and help text readable", async ({
  context,
  extensionId,
}) => {
  const options = await context.newPage();
  await options.setViewportSize({ width: 1100, height: 850 });
  await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
  const url = "https://a-very-long-gateway-host.provider.test/api/compatible/v1";
  await storeModels(options, providerSettings({ endpoints: { chat: url }, key: KEY }));
  await options.reload();

  // The masked key stays inside its own column instead of running into the status.
  const tail = options.locator(".key .ktail");
  expect(await tail.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  // Per-API addresses stay readable inside the advanced section.
  await options.locator('[data-sec="connection"] summary').click();
  const address = options.getByLabel("Chat Completions address");
  await expect(address).toHaveValue(url);
  expect((await address.boundingBox())?.width).toBeGreaterThan(200);
  // Each hint gets the width of its column, even with short model names.
  const fields = options.locator(".defaults .def");
  await expect(fields).toHaveCount(2);
  for (const field of await fields.all()) {
    const help = await field.locator(".say").boundingBox();
    expect(help?.width).toBeGreaterThan(380);
    expect(help?.width).toBe((await field.boundingBox())?.width);
  }
});

test("page translation has a searchable model choice and accepts typed batch limits independently", async ({
  context,
  extensionId,
  panelTab,
}) => {
  await storeModels(
    panelTab,
    providerSettings({
      endpoints: { chat: "https://one.provider.test/v1" },
      models: [{ id: "main-model" }, { id: "translation-only" }],
    }),
  );
  const options = await context.newPage();
  await options.setViewportSize({ width: 360, height: 740 });
  await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
  const picker = options.locator("#translation-model");
  await expect(picker).toContainText("Follow the default model");
  await picker.press("Enter");
  const follow = options
    .getByRole("dialog")
    .getByRole("button", { name: "Follow the default model" });
  await expect(follow).toBeFocused();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  const search = options.getByRole("dialog").getByRole("searchbox");
  await search.fill("translation-only");
  await search.press("Enter");
  await expect(picker).toBeFocused();
  await expect(picker).toContainText("E2E / translation-only");
  await expect(options.locator("#model-choice")).toContainText("E2E / main-model");
  const summary = options.locator(".translation summary");
  await summary.press("Enter");
  const input = options.getByRole("spinbutton", { name: "Maximum concurrency" });
  await expect(input).toHaveValue("2");
  for (const count of [1, 2, 17]) {
    await input.fill(String(count));
    await input.press("Enter");
    await expect(summary).toContainText(`Concurrent batches: ${count}`);
  }
  await input.fill("");
  await input.pressSequentially("33");
  await input.press("Tab");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(options.locator(".translation [role=alert]")).toBeVisible();
  await expect(options.locator("[data-savebar]")).toHaveCount(0);
  expect(
    await options.locator(".defaults").evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1);
  await options.reload();
  await expect(summary).toContainText("Concurrent batches: 17");
  await expect(picker).toContainText("E2E / translation-only");
  await picker.click();
  await follow.click();
  await expect(picker).toContainText("Follow the default model");
  expect(
    await options.evaluate(() =>
      chrome.storage.local.get(["model-choice", "translation-settings"]),
    ),
  ).toMatchObject({
    "model-choice": { selected: { provider: PROVIDER_ID, model: "main-model" } },
    "translation-settings": { model: "follow", language: "answer", concurrency: 17 },
  });
});

test("translation language remains independent and the numeric field fits both themes", async ({
  context,
  extensionId,
  panelTab,
}) => {
  await storeModels(
    panelTab,
    providerSettings({
      endpoints: { chat: "https://one.provider.test/v1" },
      models: [{ id: "main-model" }, { id: "vendor/fast-translator" }],
    }),
  );
  await panelTab.evaluate(() =>
    chrome.storage.local.set({
      preferences: { uiLanguage: "zh-CN", textSize: "larger", answerLanguage: "en" },
    }),
  );
  const options = await context.newPage();
  await options.setViewportSize({ width: 1160, height: 880 });
  await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
  const summary = options.locator(".translation summary");
  await expect(summary).toContainText("English");
  await summary.click();
  await options.locator("#translation-language").click();
  await options.getByRole("menuitemradio", { name: "简体中文", exact: true }).click();
  await expect(summary).toContainText("简体中文");
  const input = options.locator("#translation-concurrency");
  await input.fill("8");
  await input.press("Tab");
  await expect(summary).toContainText("8");
  for (const [width, theme] of [
    [1160, "light"],
    [320, "dark"],
  ] as const) {
    await options.setViewportSize({ width, height: 880 });
    await options.emulateMedia({ colorScheme: theme });
    await expect(options.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(input).toBeVisible();
    const defaults = options.locator(".defaults");
    expect(await defaults.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await test.info().attach(`translation-${theme}`, {
      body: await defaults.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  }
  expect(
    await options.evaluate(() => chrome.storage.local.get(["preferences", "translation-settings"])),
  ).toMatchObject({
    preferences: { answerLanguage: "en" },
    "translation-settings": { language: "zh-CN", concurrency: 8 },
  });
});

test("the gear opens the options page once and switches to it after that", async ({
  context,
  panelTab,
  extensionId,
}) => {
  const optionsPages = () =>
    context.pages().filter((p) => p.url().startsWith(`chrome-extension://${extensionId}/options`));
  await panelTab.locator("[data-toggle-settings]").click();
  await expect.poll(() => optionsPages().length).toBe(1);
  await panelTab.bringToFront();
  await panelTab.locator("[data-toggle-settings]").click();
  await expect
    .poll(() =>
      panelTab.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        return tab?.url ?? "";
      }),
    )
    .toContain("/options.html");
  expect(optionsPages()).toHaveLength(1);
});

providerTest(
  "first connection keeps the question in the real panel and only sends a probe before Send",
  async ({ context, extensionId, page, panelTab, provider, triggerAction }) => {
    await panelTab.evaluate(() =>
      chrome.storage.local.remove(["providers", "model-choice", "provider-status"]),
    );
    const source = "https://fixture.test/zh-short-news";
    const question = "Private draft: how much does this cost?";
    await page.goto(source);
    await page.bringToFront();
    await triggerAction(page);
    await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
    await panelTab.evaluate((question) => {
      const view = chrome.extension.getViews().find((view) => view !== window);
      const input = (view as Window | undefined)?.document.querySelector("textarea");
      if (!input) throw new Error("Missing panel input");
      input.value = question;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, question);
    const opened = context.waitForEvent("page");
    await clickPanel(panelTab, "[data-no-model] button");
    const options = await opened;
    await options.waitForURL(`chrome-extension://${extensionId}/options.html#/models/connect/*`);
    expect(await options.content()).not.toContain(question);
    await options.locator("[data-add-provider]").first().click();
    await options.getByLabel("Provider name").fill("Local");
    await options.getByLabel("API address").fill(provider.baseURL);
    await options.getByRole("button", { name: "Add model", exact: true }).click();
    await options.getByLabel("Model ID", { exact: true }).fill("main-model");
    await options.locator("[data-add-model]").click();
    await options.locator("[data-connect-test]").click();
    const probe = await provider.next();
    expect(probe.body).toContain("ping");
    expect(probe.body).not.toContain(question);
    expect(probe.body).not.toContain(source);
    probe.replay();
    await options.locator("[data-connect-save]").click();
    await expect
      .poll(() =>
        options.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });
          return tab?.url;
        }),
      )
      .toBe(source);
    await options.close();
    await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
    await expect.poll(() => panelValues(panelTab, "[data-send]:enabled")).toHaveLength(1);
    expect(provider.calls).toHaveLength(1);
    await clickPanel(panelTab, "[data-send]");
    const answer = await provider.next();
    expect(answer.body).toContain(question);
    expect(answer.body).not.toContain("options.html");
    answer.replay();
    await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  },
);

providerTest(
  "a provider added on the options page is detected, listed, tested, saved and then answers",
  async ({ context, extensionId, page, panelTab, provider, triggerAction }) => {
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
    await options.locator("[data-add-provider]").first().click();
    await options.getByLabel("Provider name").fill("Local");
    await options.getByLabel("API address").fill(provider.baseURL);

    // Responses and Gemini answer 404; Chat Completions and Anthropic stream.
    await options.locator("[data-detect]").click();
    const probes = [await provider.next(), await provider.next()];
    expect(probes.map((p) => p.protocol).sort()).toEqual(["anthropic", "chat"]);
    expect(probes.find((p) => p.protocol === "anthropic")?.model).toBe("claude-e2e");
    for (const probe of probes) probe.replay();
    await expect(options.locator('[data-lane="anthropic"] .res.ok')).toBeVisible();
    await expect(options.getByRole("radio", { name: /Chat Completions/ })).toBeChecked();
    await expect(options.locator("[data-lanes-foot]")).toContainText("Chat Completions");

    await options.locator("[data-fetch]").first().click();
    await options.getByRole("button", { name: /^All/ }).click();
    await options.locator('[data-model="main-model"] input[type="checkbox"]').check();
    await options.locator("[data-test-enabled]").click();
    const test = await provider.next();
    expect(JSON.parse(test.body)).toMatchObject({ model: "main-model", tool_choice: "required" });
    test.replay();
    await options.locator("[data-save]").click();
    await expect(options.locator("[data-savebar]")).toHaveCount(0);

    const saved = await options.evaluate(() =>
      chrome.storage.local.get(["providers", "provider-status"]),
    );
    const local = (
      saved.providers as { providers: { id: string; name: string; endpoints: object }[] }
    ).providers.find((p) => p.name === "Local");
    // Anthropic answered, but detection alone must not configure it.
    expect(local?.endpoints).toEqual({ chat: provider.baseURL });
    await expect
      .poll(async () => {
        const status = await options.evaluate(() => chrome.storage.local.get("provider-status"));
        const entry = (status["provider-status"] as Record<string, { models: object }>)?.[
          local?.id ?? ""
        ];
        return entry?.models;
      })
      .toMatchObject({ "main-model": { ok: true } });

    await options.locator("#model-choice").click();
    await options.getByRole("option").filter({ hasText: "Local / main-model" }).click();
    await expect
      .poll(() => options.evaluate(() => chrome.storage.local.get("model-choice")))
      .toMatchObject({
        "model-choice": { selected: { provider: local?.id, model: "main-model" } },
      });
    expect(local?.id).not.toBe(PROVIDER_ID);

    // The panel helpers find the side panel among extension views; the options page is one too.
    await options.close();
    await page.goto("https://fixture.test/zh-short-news");
    await page.bringToFront();
    await triggerAction(page);
    await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
    await clickPanel(panelTab, "[data-summarize]");
    const answer = await provider.next();
    expect(answer).toMatchObject({ protocol: "chat", model: "main-model" });
    answer.replay();
    await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  },
);
