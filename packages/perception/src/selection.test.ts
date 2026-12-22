import { expect, test } from "vitest";
import { loadHtml } from "../test/fixtures";
import { locate } from "./anchor";
import { anchorOf, selectedText } from "./selection";

function select(html: string, selector = "main") {
  const { document } = loadHtml(`<main>${html}</main>`);
  const range = document.createRange();
  range.selectNodeContents(document.querySelector(selector) as Element);
  document.getSelection()?.addRange(range);
  return document;
}

test("text is taken from the page and rich editors, never from a focused form field", () => {
  const page = select(' <p>Some words</p><div contenteditable tabindex="0">Draft</div><textarea>');
  expect(selectedText(page)).toContain("Some words");
  page.querySelector<HTMLElement>("[contenteditable]")?.focus();
  expect(selectedText(page)).toContain("Draft");
  page.querySelector("textarea")?.focus();
  expect(selectedText(page)).toBe("");
});

const words = (from: number) => Array.from({ length: 60 }, (_, i) => `word${from + i}`).join(" ");

test.each([
  ["a short phrase", "One <b>short</b> phrase", "One short phrase"],
  ["a run of paragraphs", `<p>${words(1)}</p><p>${words(61)}</p>`, `${words(1)}\n\n${words(61)}`],
])("%s can be found again from its own first and last characters", (_, html, text) => {
  const found = locate(select(html), anchorOf(text));
  expect(found.status).toBe("found");
  if (found.status === "found")
    expect(found.range.toString().replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
});

test("a phrase that repeats is ambiguous, not guessed", () => {
  const document = select("<p>caching here</p><p>caching there</p>");
  expect(locate(document, anchorOf("caching")).status).toBe("ambiguous");
});
