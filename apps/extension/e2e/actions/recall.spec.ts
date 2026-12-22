import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./actor-page";

const ROLES =
  "button|link|textbox|searchbox|combobox|checkbox|radio|switch|slider|spinbutton|tab|menuitem|option|listbox";
/**
 * A long name is cut for the model; its start is enough to tell controls apart.
 * Where words of two elements meet, one side may put a space and the other not.
 */
const key = (role: string, name: string) =>
  `${role} ${name.replace(/[\s\u200b\u00ad]+/g, "").slice(0, 60)}`;

/** What Playwright, whose rules follow the browsers' own, finds on the page. */
async function reference(page: Page) {
  const text = await page.locator("body").ariaSnapshot();
  const line = new RegExp(`^\\s*- '?(${ROLES})\\b(?: ("(?:[^"\\\\]|\\\\.)*"))?`, "gm");
  // Options are part of their select's line for the model.
  return [...text.matchAll(line)]
    .filter(([, role]) => role !== "option")
    .map(([, role = "", name]) => key(role, name ? (JSON.parse(name) as string) : ""));
}

function recall(expected: string[], lines: [string, number][]) {
  const text = lines.map(([line]) => line).join("\n");
  const found = new Map<string, number>();
  const control = new RegExp(`\\[a\\d+\\] (${ROLES})(?: ("(?:[^"\\\\]|\\\\.)*"))?`, "g");
  for (const [, role = "", name] of text.matchAll(control)) {
    const k = key(role, name ? (JSON.parse(name) as string) : "");
    found.set(k, (found.get(k) ?? 0) + 1);
  }
  const missed = expected.filter((k) => {
    const left = found.get(k) ?? 0;
    found.set(k, left - 1);
    return left <= 0;
  });
  return { rate: 1 - missed.length / expected.length, missed: [...new Set(missed)].slice(0, 15) };
}

const pages = [
  "zh-long-article",
  "zh-short-news",
  "en-mdn-using-fetch",
  "en-mdn-html-elements",
  "en-mdn-array",
];
for (const name of pages) {
  test(`finds at least 95% of the controls Playwright finds: ${name}`, async ({ open, page }) => {
    const actor = await open(readFileSync(`bench/fixtures/pages/${name}.html`, "utf8"));
    const expected = await reference(page);
    const { lines } = await actor.look({ reach: 10_000 });
    const { rate, missed } = recall(expected, lines);
    test.info().annotations.push({
      type: "recall",
      description: `${name}: ${(rate * 100).toFixed(1)}% of ${expected.length}`,
    });
    expect(expected.length).toBeGreaterThan(0);
    expect(rate, missed.join("\n")).toBeGreaterThanOrEqual(0.95);
  });
}
