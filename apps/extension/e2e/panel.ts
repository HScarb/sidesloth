import { expect, type Page } from "@playwright/test";
import type { browser } from "wxt/browser";

declare const chrome: typeof browser;

/** The real side panel is not a Playwright Page. Use a separate extension tab as its handle. */
export function panelValues(helper: Page, selector: string, attribute?: string) {
  return helper.evaluate(
    ({ selector, attribute }) => {
      const view = chrome.extension.getViews().find((view) => view !== window);
      const doc = view && "document" in view ? (view.document as Document) : null;
      return [...(doc?.querySelectorAll(selector) ?? [])].map((el) =>
        attribute ? el.getAttribute(attribute) : el.textContent,
      );
    },
    { selector, attribute },
  );
}

export async function clickPanel(helper: Page, selector: string, text?: string) {
  await helper.evaluate(
    ({ selector, text }) => {
      const view = chrome.extension.getViews().find((view) => view !== window);
      const doc = view && "document" in view ? (view.document as Document) : null;
      const buttons = [...(doc?.querySelectorAll<HTMLButtonElement>(selector) ?? [])];
      const button = buttons.find((item) => text === undefined || item.textContent === text);
      if (!button || button.disabled)
        throw new Error(`Missing or disabled ${selector} ${text ?? ""}`);
      button.click();
    },
    { selector, text },
  );
}

export async function askAgent(helper: Page, question: string) {
  await clickPanel(helper, "[data-mode-menu]");
  await clickPanel(helper, "[data-mode=agent]");
  await helper.evaluate((text) => {
    const view = chrome.extension.getViews().find((view) => view !== window);
    const input = (view as Window | undefined)?.document.querySelector("textarea");
    if (!input) throw new Error("Missing panel input");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, question);
  await clickPanel(helper, "[data-send]");
}

export async function openPageDetails(helper: Page) {
  await expect.poll(() => panelValues(helper, "[data-access=granted]")).toHaveLength(1);
  if (!(await panelValues(helper, "[data-doc]")).length) await clickPanel(helper, "[data-page]");
  await expect.poll(() => panelValues(helper, "[data-doc]")).toHaveLength(1);
}

export async function closePanel(helper: Page) {
  await helper.evaluate(() => {
    const view = chrome.extension.getViews().find((view) => view !== window);
    if (!view) throw new Error("Missing side panel");
    (view as Window).close();
  });
  await expect
    .poll(() =>
      helper.evaluate(
        async () => (await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })).length,
      ),
    )
    .toBe(0);
}
