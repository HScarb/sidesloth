// Loads a saved page from bench/fixtures/pages into a happy-dom window, with
// script execution and resource loading off (the happy-dom defaults).
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";

export const FIXTURES = [
  "zh-long-article",
  "en-mdn-using-fetch",
  "en-mdn-html-elements",
  "zh-short-news",
  "en-mdn-array",
] as const;

export function fixtureHtml(name: string) {
  return readFileSync(
    new URL(`../../../bench/fixtures/pages/${name}.html`, import.meta.url),
    "utf8",
  );
}

export function loadHtml(html: string, url = "https://fixture.test/page") {
  const window = new Window({ url });
  window.document.write(html);
  return { window, document: window.document as unknown as Document };
}

export function loadFixture(name: string) {
  return loadHtml(fixtureHtml(name), `https://fixture.test/${name}`);
}
