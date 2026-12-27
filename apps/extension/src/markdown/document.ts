import type { MarkdownRef, PageRef } from "@sidesloth/core";
import type { TextAnchor } from "@sidesloth/perception";
import * as z from "zod/mini";
import { markdownRefSchema } from "../platform/chat-schema";

export type MarkdownSection = { id: string; title: string; text: string; anchor: TextAnchor };
export type MarkdownDocument = {
  ref: MarkdownRef;
  page: PageRef;
  documentId: string;
  snapshotId: string;
  sections: MarkdownSection[];
  markdown: string;
};

const id = z.string().check(z.minLength(1));
const stored = z.strictObject({
  ref: markdownRefSchema,
  page: z.object({
    tabId: z.int().check(z.nonnegative()),
    url: z.url({ protocol: /^https?$/ }),
    title: z.string(),
  }),
  documentId: id,
  snapshotId: id,
  header: id,
  sections: z
    .array(
      z.object({
        id,
        title: z.string(),
        text: id,
        anchor: z.object({ start: z.string(), end: z.string() }),
      }),
    )
    .check(z.minLength(1), z.maxLength(500)),
});
const mime = "application/vnd.sidesloth.markdown+json";

/** Keep the header as written at extraction time, even after a language change. */
export function documentHeader(file: MarkdownDocument) {
  const length = file.sections.reduce((sum, s) => sum + s.text.length + 2, 1);
  return file.markdown.slice(0, -length);
}

export function saveDocument(doc: z.infer<typeof stored>) {
  return new Blob([JSON.stringify(stored.parse(doc))], { type: mime });
}

export async function loadDocument(
  blob: Blob | undefined,
  expected: string,
): Promise<MarkdownDocument | null> {
  if (!blob || blob.type !== mime || blob.size > 4 * 1024 * 1024) return null;
  try {
    const { header, ...file } = stored.parse(JSON.parse(await blob.text()));
    if (
      file.ref.id !== expected ||
      file.ref.sections !== file.sections.length ||
      new Set(file.sections.map((s) => s.id)).size !== file.sections.length
    )
      return null;
    const markdown = `${[header, ...file.sections.map((s) => s.text)].join("\n\n")}\n`;
    return { ...file, markdown };
  } catch {
    return null;
  }
}
