import type { PageDoc } from "@sidesloth/perception";
import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { loadDocument } from "../markdown/document";
import { read } from "../platform/page-access";
import { executeMarkdown } from "./markdown";
import type { MarkdownJob } from "./runtime";

vi.mock("../platform/page-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/page-access")>()),
  read: vi.fn(),
}));
const page = {
  tabId: 4,
  url: "https://example.org/notes?token=private#secret",
  title: "Light / chart",
};
const anchor = { start: "First", end: "paragraph" };
const doc: PageDoc = {
  snapshotId: "hash",
  title: page.title,
  url: page.url,
  lang: "en",
  published: "2026-12-27",
  byline: "West",
  scope: "full",
  chars: 80,
  truncated: false,
  chunks: [
    { id: "c1", headings: [page.title], anchor, text: `# ${page.title}\n\nFirst paragraph` },
    { id: "c2", headings: [page.title], anchor, text: "More" },
    { id: "c3", headings: ["End"], anchor, text: "## End\n\nLast" },
  ],
};
function job(): MarkdownJob {
  return {
    signal: new AbortController().signal,
    onRead: vi.fn(),
    file: vi.fn(),
    user: {
      id: "question",
      metadata: { windowId: 8, mode: "qa", kind: "extract", createdAt: 0 },
      role: "user",
      parts: [
        { type: "text", text: "Extract" },
        { type: "data-page", data: page },
      ],
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  fakeBrowser.reset();
});
async function extract(article: PageDoc) {
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  const tab = await fakeBrowser.tabs.create({ url: page.url });
  vi.spyOn(fakeBrowser.tabs, "get").mockImplementation(async () => ({
    ...tab,
    windowId: 8,
    id: 4,
  }));
  vi.mocked(read).mockResolvedValue({ ok: true, snapshot: { doc: article, documentId: "doc" } });
  const result = await executeMarkdown(job());
  if (!result.ok) throw Error(JSON.stringify(result));
  expect(await loadDocument(result.blob, "different")).toBeNull();
  const file = await loadDocument(result.blob, result.ref.id);
  if (!file) throw Error("missing document");
  return file;
}
test("a local article needs no model and preserves paragraphs, clean provenance and stable anchors", async () => {
  const file = await extract(doc);
  expect(file.ref.name).toBe("Light - chart.md");
  expect(file.sections).toHaveLength(2);
  expect(file.sections[0]?.text).toBe("First paragraph\n\nMore");
  expect(file.sections[0]?.anchor).toEqual(anchor);
  expect(file.markdown).toContain("https://example.org/notes");
  expect(file.markdown).toContain("West");
  expect(file.markdown).not.toContain("private");
  expect(file.markdown.match(/^# /gm)).toHaveLength(1);
  expect(file.markdown.endsWith("## End\n\nLast\n")).toBe(true);
});
test("separate versions label missing content inside the export", async () => {
  const file = await extract({ ...doc, restriction: "folded" });
  expect(file.ref.partial).toBe("folded");
  expect(file.markdown).toMatch(/^> /m);
});
test("a different tab is never read and malformed archives are not shown", async () => {
  vi.mocked(read).mockClear();
  vi.spyOn(fakeBrowser.tabs, "get").mockRejectedValue(new Error("gone"));
  expect(await executeMarkdown(job())).toMatchObject({ ok: false, turn: { pageError: "changed" } });
  expect(read).not.toHaveBeenCalled();
  expect(
    await loadDocument(new Blob(["{}"], { type: "application/vnd.sidesloth.markdown+json" }), "v1"),
  ).toBeNull();
});
