import { expect, test } from "vitest";
import { messageSchema, partSchema } from "./chat-schema";

const user = (kind: string, markdown?: unknown, page = false) => ({
  id: "turn",
  role: "user",
  metadata: { windowId: 1, createdAt: 0, mode: "qa", kind, markdown },
  parts: [
    { type: "text", text: "extract" },
    ...(page
      ? [{ type: "data-page", data: { tabId: 3, url: "https://example.org", title: "Article" } }]
      : []),
  ],
});

test("an extraction only takes its source page, a digest only takes unique sections of a saved file", () => {
  const original = { id: "v1", recipient: "provider" };
  expect(messageSchema.safeParse(user("extract", undefined, true)).success).toBe(true);
  expect(messageSchema.safeParse(user("supplement", original)).success).toBe(true);
  expect(messageSchema.safeParse(user("digest", { ...original, sections: ["c1"] })).success).toBe(
    true,
  );
  for (const invalid of [
    user("extract"),
    user("extract", original, true),
    user("question", original),
    user("digest", original),
    user("digest", { ...original, sections: ["c1", "c1"] }),
    user("supplement", original, true),
  ]) {
    expect(messageSchema.safeParse(invalid).success).toBe(false);
  }
});

test("a result and a referenced text attachment keep their document IDs on the wire", () => {
  const ref = {
    type: "data-markdown",
    data: { id: "v1", name: "article.md", kind: "extract", chars: 128, sections: 2 },
  };
  const data = {
    id: "text-copy",
    name: "article.md",
    kind: "text",
    mediaType: "text/markdown",
    bytes: 100,
    markdownId: "v1",
  };
  expect(partSchema.safeParse(ref).data).toEqual(ref);
  expect(partSchema.parse({ type: "data-file", data })).toEqual({ type: "data-file", data });
  expect(
    partSchema.safeParse({ type: "data-file", data: { ...data, kind: "image" } }).success,
  ).toBe(false);
});
