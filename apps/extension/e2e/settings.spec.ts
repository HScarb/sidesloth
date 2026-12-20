import { expect } from "@playwright/test";
import type { browser } from "wxt/browser";
import { test } from "./fixtures";
import { test as providerTest } from "./provider";

declare const chrome: typeof browser;

const KEY = "sk-test-E2Eunique7c41";

// Keep the ungranted path on the production build: the browser prompt cannot be automated.
test("settings save the provider without showing the key again, and test connection sends nothing ungranted", async ({
  context,
  panelTab,
}) => {
  const provider: string[] = [];
  context.on("request", (request) => {
    if (request.url().includes("provider.test")) provider.push(request.url());
  });
  const logs: string[] = [];
  panelTab.on("console", (message) => logs.push(message.text()));

  await panelTab.getByRole("button", { name: /settings|设置/i }).click();
  await panelTab.locator("input[name=baseURL]").fill("https://one.provider.test/v1");
  await panelTab.locator("input[name=apiKey]").fill(KEY);
  await panelTab.locator("input[name=mainModel]").fill("main-model");
  await panelTab.locator("button[type=submit]").click();
  await expect(panelTab.locator("[data-notice=settings_saved]")).toBeVisible();
  await expect(panelTab.locator("input[name=apiKey]")).toHaveValue("");

  const stored = await panelTab.evaluate(() => chrome.storage.local.get("settings"));
  expect(stored).toMatchObject({
    settings: { version: 1, provider: { baseURL: "https://one.provider.test/v1", apiKey: KEY } },
  });

  await expect(panelTab.locator("[data-access-needed]")).toBeVisible();
  await panelTab.getByRole("button", { name: /test connection|测试连接/i }).click();
  await expect(panelTab.locator("[data-notice=error_no_permission]")).toBeVisible();

  await panelTab.reload();
  await panelTab.getByRole("button", { name: /settings|设置/i }).click();
  await expect(panelTab.locator("input[name=baseURL]")).toHaveValue("https://one.provider.test/v1");
  await expect(panelTab.locator("input[name=mainModel]")).toHaveValue("main-model");
  await expect(panelTab.locator("input[name=apiKey]")).toHaveValue("");
  expect(await panelTab.content()).not.toContain(KEY);

  // A new origin with the key left as saved drops the key instead of sending it there.
  await panelTab.locator("input[name=baseURL]").fill("https://two.provider.test/v1");
  await panelTab.locator("button[type=submit]").click();
  await expect(panelTab.locator("[data-notice=settings_key_cleared]")).toBeVisible();
  const moved = await panelTab.evaluate(() => chrome.storage.local.get("settings"));
  expect(moved).toMatchObject({
    settings: { provider: { baseURL: "https://two.provider.test/v1", apiKey: "" } },
  });

  expect(provider).toEqual([]);
  expect(logs.join("\n")).not.toContain(KEY);
});

providerTest(
  "a text-only connection test disables Agent but leaves Q&A available",
  async ({ panelTab, provider }) => {
    await expect(panelTab.locator("[data-mode=agent]")).toBeEnabled();
    await panelTab.locator("[data-toggle-settings]").click();
    await expect(panelTab.locator("input[name=mainModel]")).toHaveValue("main-model");
    await panelTab.getByRole("button", { name: /test connection|测试连接/i }).click();
    const probe = await provider.next();
    expect(JSON.parse(probe.body)).toMatchObject({
      tool_choice: "required",
      tools: [{ function: { name: "ping" } }],
    });
    probe.replay();
    await expect(panelTab.locator("[data-notice=settings_test_no_tools]")).toBeVisible();
    await panelTab.reload();
    await expect(panelTab.locator("[data-mode=agent]")).toBeDisabled();
    await expect(panelTab.locator("[data-mode=qa]")).toBeEnabled();
    expect(provider.calls).toHaveLength(1);
  },
);
