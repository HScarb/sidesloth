import { afterEach, expect, test, vi } from "vitest";
import { FIXTURES, fixtureHtml, loadFixture, loadHtml } from "../test/fixtures";
import { locate } from "./anchor";
import { readPage } from "./index";
import { MAX_ELEMENTS } from "./scope";
import type { PageDoc } from "./types";

const windows: { happyDOM: { close(): Promise<void> } }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(windows.splice(0).map((window) => window.happyDOM.close()));
});

function open(html: string, url?: string) {
  const loaded = loadHtml(html, url);
  windows.push(loaded.window);
  return loaded;
}

async function read(document: Document, opts?: { maxChars?: number }): Promise<PageDoc> {
  const result = await readPage(document, opts);
  if (!result.ok) throw new Error("expected a readable page");
  return result.doc;
}

test.each(FIXTURES)(
  "%s: every chunk sits under its headings and its anchor finds one place",
  async (name) => {
    const loaded = loadFixture(name);
    windows.push(loaded.window);
    const doc = await read(loaded.document);
    expect(doc.scope).toBe("full");
    expect(doc.chunks.length).toBeGreaterThan(0);
    expect(doc.chunks.map((chunk) => chunk.id)).toEqual(doc.chunks.map((_, i) => `c${i + 1}`));
    for (const chunk of doc.chunks) {
      expect(locate(loaded.document, chunk.anchor).status, chunk.id).toBe("found");
      const own = chunk.text.match(/^#{1,3} (.+)$/m)?.[1];
      if (own && chunk.text.startsWith("#")) expect(chunk.headings.at(-1)).toBe(own);
    }
  },
);

test("sections keep their heading path and h1 to h3 sections never share a chunk", async () => {
  const { document } = open(fixtureHtml("zh-long-article"));
  const doc = await read(document);
  const firstYear = doc.chunks.filter(
    (chunk) => chunk.headings[0] === "二、第一年：翻新馆舍与清点家底",
  );
  expect(firstYear.length).toBeGreaterThan(0);
  expect(firstYear[0]?.text).toContain("白蚁");
  for (const chunk of doc.chunks) {
    expect(chunk.text.match(/^#{1,3} /gm)?.length ?? 0).toBeLessThanOrEqual(1);
  }
  expect(
    doc.chunks.some((chunk) => chunk.text.includes("| 年借阅量（册） | 23,000 | 61,500 |")),
  ).toBe(true);
});

test("article export excludes collapsed and hidden text until the reader opens it", async () => {
  const { document } = open(
    `<title>Test</title><body><article><p>${"A visible sentence about lighthouses. ".repeat(20)}</p><details><summary>More</summary><p>${"hidden details of the signal. ".repeat(20)}</p></details><aside hidden>hidden key</aside></article></body>`,
  );
  const article = async () => {
    const result = await readPage(document, { article: true });
    if (!result.ok) throw Error("Missing article");
    return result.doc;
  };
  const first = await article();
  expect(first.chunks.map((c) => c.text).join(" ")).not.toContain("hidden");
  expect(first.restriction).toBe("folded");
  document.querySelector("details")?.setAttribute("open", "");
  const second = await article();
  expect(second.restriction).toBeUndefined();
  expect(second.chunks.map((c) => c.text).join(" ")).toContain("hidden details");
});

test("form values never reach the chunks, in the article or around it", async () => {
  const article = Array.from(
    { length: 6 },
    (_, i) => `<p>正文段落 ${i} 讲的是读页时不读表单。</p>`,
  ).join("");
  const { document } = open(
    `<title>t</title><body><article><h1>标题</h1>${article}<form><label>名字</label>
    <input name="a" value="secret-in-attribute"><input type="password" value="pw-in-attribute">
    <textarea>draft-in-textarea</textarea><select><option selected>chosen-option</option></select>
    <button>button-label</button></form><p>结尾段落。</p></article></body>`,
  );
  const typed = document.querySelector("input");
  if (typed) typed.value = "typed-by-user";
  const zh = loadFixture("zh-long-article");
  windows.push(zh.window);
  for (const doc of [await read(document), await read(zh.document)]) {
    const all = doc.chunks.map((chunk) => chunk.text).join("\n");
    for (const secret of [
      "secret-in-attribute",
      "pw-in-attribute",
      "draft-in-textarea",
      "chosen-option",
      "typed-by-user",
      "hunter2-secret",
      "reader-login-name",
      "评论框里还没发出去的草稿内容",
      "搜索框里的旧查询词",
    ]) {
      expect(all).not.toContain(secret);
    }
  }
});

test("the same page reads to the same snapshot, and one changed character changes it", async () => {
  const html = fixtureHtml("en-mdn-using-fetch");
  const first = await read(open(html).document);
  const again = await read(open(html).document);
  expect(again).toEqual(first);
  const changed = await read(
    open(html.replace("Locked and disturbed streams", "Locked and disturbed streamz")).document,
  );
  expect(changed.snapshotId).not.toBe(first.snapshotId);
  const elsewhere = await read(open(html, "https://other.test/page").document);
  expect(elsewhere.snapshotId).not.toBe(first.snapshotId);
});

function bigPage(withMain: boolean) {
  const rows = Array.from(
    { length: MAX_ELEMENTS / 2 + 10 },
    (_, i) => `<li><span>item ${i}</span></li>`,
  ).join("");
  const article = Array.from(
    { length: 8 },
    (_, i) => `<h2>Part ${i}</h2><p>${"Main text sentence. ".repeat(20)}</p>`,
  ).join("");
  const main = withMain
    ? `<main><h1>Big page</h1>${article}</main>`
    : `<div><h1>Big page</h1>${article}</div>`;
  const form = `<form><input value="fallback-secret"><textarea>fallback-draft</textarea>
    <select><option selected>fallback-option</option></select><button>fallback-button</button></form>`;
  return `<title>big</title><body><nav><ul>${rows}</ul></nav>${main}${form}</body>`;
}

test("a page over the element limit hands only its main subtree to the extractor", async () => {
  const doc = await read(open(bigPage(true)).document);
  expect(doc.scope).toBe("main-subtree");
  const all = doc.chunks.map((chunk) => chunk.text).join("\n");
  expect(all).toContain("Main text sentence.");
  expect(all).not.toContain("item 100");
});

test("a large page without a main element is read as text, yielding to the page as it goes", async () => {
  const { document } = open(bigPage(false));
  const timer = vi.spyOn(globalThis, "setTimeout");
  const doc = await read(document);
  expect(doc.scope).toBe("text-fallback");
  expect(timer).toHaveBeenCalled();
  const all = doc.chunks.map((chunk) => chunk.text).join("\n");
  expect(all).toContain("Main text sentence.");
  for (const secret of [
    "fallback-secret",
    "fallback-draft",
    "fallback-option",
    "fallback-button",
  ]) {
    expect(all).not.toContain(secret);
  }
  expect(doc.chunks.some((chunk) => chunk.headings.includes("Part 3"))).toBe(true);
});

test("maxChars keeps whole chunks from the start and marks the snapshot truncated", async () => {
  const { document } = open(fixtureHtml("en-mdn-array"));
  const full = await read(document);
  const cut = await read(document, { maxChars: 5000 });
  expect(full.truncated).toBe(false);
  expect(cut.truncated).toBe(true);
  expect(cut.chars).toBeLessThanOrEqual(5000);
  expect(cut.chunks).toEqual(full.chunks.slice(0, cut.chunks.length));
});

test("a page with no readable text is empty, not an empty snapshot", async () => {
  const { document } = open(
    "<title>app</title><body><div id=app><button>Go</button><input></div></body>",
  );
  expect(await readPage(document)).toEqual({ ok: false, reason: "empty" });
});

test("reading makes no network requests", async () => {
  const { document, window } = open(fixtureHtml("zh-long-article"));
  const calls = [
    vi.spyOn(globalThis, "fetch"),
    vi.spyOn(window, "fetch"),
    vi.spyOn(window.XMLHttpRequest.prototype, "open"),
  ];
  await read(document);
  await read(open(bigPage(false)).document);
  for (const call of calls) expect(call).not.toHaveBeenCalled();
});
