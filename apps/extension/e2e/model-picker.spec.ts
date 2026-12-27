import { expect } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { PROVIDER_ID, providerSettings, storeModels } from "./models";
import { clickPanel, panelValues } from "./panel";
import { test as providerTest } from "./provider";

declare const chrome: typeof browser;

const flash = "volcengine/deepseek-v4.1-flash";
const second = "dashscope/deepseek-v4.1-flash";

test("an old manual model gets its offline capabilities in settings and the narrow panel", async ({
  context,
  extensionId,
  panelTab,
}, info) => {
  const settings = providerSettings({
    endpoints: { chat: "https://relay.provider.test/v1" },
    models: [
      flash,
      second,
      "deepseek-v4-pro",
      "qwen3.8-flash",
      "claude-sonnet-4-6",
      "gemini-2.5-flash",
      "gpt-5.5",
    ].map((id) => ({ id })),
  });
  await storeModels(panelTab, settings, flash);
  await panelTab.setViewportSize({ width: 320, height: 800 });
  await panelTab.evaluate(
    ([id, model]) =>
      chrome.storage.local.set({
        "provider-status": {
          [id]: {
            keys: {},
            models: { [model]: { ok: true, protocol: "chat", toolCalls: false, testedAt: 1 } },
          },
        },
      }),
    [PROVIDER_ID, flash] as const,
  );
  const options = await context.newPage();
  await options.setViewportSize({ width: 1250, height: 950 });
  await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
  const selected = options.locator("#model-choice");
  await expect(selected).toContainText("DeepSeek V4.1 Flash");
  const row = options.locator(`.mrow[data-model="${flash}"]`);
  await expect(row).toContainText(flash);
  for (const capability of ["Tool calls", "Image input", "Reasoning"]) {
    await expect(
      row.getByRole("img", { name: `${capability}: Supported`, exact: true }),
    ).toBeVisible();
  }
  await expect(
    options
      .locator('.mrow[data-model="deepseek-v4-pro"]')
      .getByRole("img", { name: "Image input: Not supported" }),
  ).toBeVisible();
  await options.screenshot({ path: info.outputPath("api.png"), animations: "disabled" });
  await row.scrollIntoViewIfNeeded();
  await options.screenshot({ path: info.outputPath("models.png"), animations: "disabled" });
  await selected.click();
  const popup = options.getByRole("dialog");
  await expect(popup.getByRole("option").filter({ hasText: "DeepSeek V4.1 Flash" })).toHaveCount(2);
  await popup.getByRole("searchbox").fill("dashscope");
  await popup.getByRole("option").click();
  await expect(selected).toContainText(second);
  await expect(options.locator("[data-savebar]")).toHaveCount(0);
  await panelTab.bringToFront();
  const trigger = panelTab.locator("[data-model-menu]");
  await expect(trigger).toHaveAttribute("title", new RegExp(second.replaceAll(".", "\\.")));
  await trigger.click();
  await expect(panelTab.locator("[data-effort]")).toHaveText(["Default", "Low", "High", "Max"]);
  await expect(panelTab.locator("[role=option][aria-selected=true]")).toContainText(second);
  await panelTab.locator('[data-effort="max"]').click();
  await expect(panelTab.locator('[data-effort="max"]')).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(() => panelTab.evaluate(() => chrome.storage.local.get("model-choice")))
    .toMatchObject({
      "model-choice": {
        selected: { model: second },
        effort: { [`${PROVIDER_ID}/${second}`]: "max" },
      },
    });
  await panelTab.screenshot({ path: info.outputPath("panel.png"), animations: "disabled" });
  await panelTab.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  expect(await panelTab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    320,
  );
  expect(await options.evaluate(() => chrome.storage.local.get("providers"))).toEqual({
    providers: settings,
  });
});

test("dark, large-text menus fit the viewport and share keyboard dismissal", async ({
  panelTab,
  context,
  extensionId,
}, info) => {
  await storeModels(
    panelTab,
    providerSettings({
      endpoints: { chat: "https://relay.provider.test/v1" },
      models: [flash, second, "gpt-5.5", "claude-sonnet-4-6"].map((id) => ({ id })),
    }),
    flash,
  );
  await panelTab.evaluate(() =>
    chrome.storage.local.set({
      preferences: { theme: "dark", textSize: "larger", uiLanguage: "zh-CN" },
    }),
  );
  const options = await context.newPage();
  await options.setViewportSize({ width: 420, height: 720 });
  await options.goto(`chrome-extension://${extensionId}/options.html#/preferences`);
  await expect(options.locator("html")).toHaveAttribute("data-theme", "dark");
  const language = options.locator("#answer-language");
  await language.press("ArrowDown");
  await expect(options.locator("[role=menuitemradio][aria-checked=true]")).toBeFocused();
  await options.screenshot({ path: info.outputPath("language-dark.png"), animations: "disabled" });
  await options.keyboard.press("Escape");
  await expect(language).toBeFocused();
  await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
  const trigger = options.locator("#model-choice");
  await trigger.press("Enter");
  const selected = options.locator("[role=option][aria-selected=true]");
  await expect(selected).toBeFocused();
  await expect(options.getByRole("dialog")).toContainText("未测试");
  await options.screenshot({ path: info.outputPath("picker-dark.png"), animations: "disabled" });
  for (const popup of [options.getByRole("dialog"), selected]) {
    expect(await popup.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
      1,
    );
  }
  await options.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

providerTest(
  "the selected API and effort reach the provider with the original routed ID",
  async ({ context, extensionId, panelTab, provider, page, triggerAction }) => {
    await storeModels(
      panelTab,
      providerSettings({ endpoints: { chat: provider.baseURL }, models: [{ id: flash }] }),
      flash,
    );
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html#/models`);
    await options.locator('[data-lane="anthropic"] input').check();
    await options.locator("[data-save]").click();
    await expect(options.locator("[data-savebar]")).toHaveCount(0);
    await options.locator(".mrow .macts button").last().click();
    const levels = options.locator("[data-drawer] [data-effort] button");
    await expect(levels).toHaveText(["Default", "Low", "High", "Max"]);
    await levels.filter({ hasText: "Max" }).click();
    await expect(levels.last()).toHaveAttribute("aria-pressed", "true");
    await options.close();
    expect(provider.calls).toEqual([]);
    await page.goto("https://fixture.test/zh-short-news");
    await page.bringToFront();
    await triggerAction(page);
    await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
    await clickPanel(panelTab, "[data-summarize]");
    const answer = await provider.next();
    expect(answer).toMatchObject({ protocol: "anthropic", model: flash });
    expect(JSON.parse(answer.body)).toMatchObject({ output_config: { effort: "max" } });
    answer.replay();
    await expect.poll(() => panelValues(panelTab, "[data-message=done]")).toHaveLength(1);
  },
);
