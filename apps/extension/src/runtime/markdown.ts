import type { MarkdownRef, PageError, PageRef } from "@sidesloth/core";
import type { CallRecord } from "@sidesloth/llm";
import { browser } from "wxt/browser";
import { loadDocument, type MarkdownSection, saveDocument } from "../markdown/document";
import { matchesPage, read, type Snapshot, site } from "../platform/page-access";
import { loadPreferences } from "../platform/preferences";
import { format, loadMessages, type MessageKey } from "../ui/i18n";
import { digestDocument, supplementDocument } from "./markdown-model";
import type { MarkdownJob, MarkdownOutcome } from "./runtime";

function failed(pageError?: PageError): MarkdownOutcome {
  return { ok: false, turn: { status: "failed", kind: "error", pageError } };
}
const line = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 240);
const escapeLabel = (label: string) => line(label).replace(/[\\<>[\]`*_]/g, "\\$&");
function filename(title: string) {
  const stem = Array.from(title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "-"))
    .slice(0, 56)
    .join("")
    .replace(/[. ]+$/, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem) ? `_${stem}` : stem || "article";
}

async function localize() {
  const messages = await loadPreferences()
    .then((p) => loadMessages(p.uiLanguage))
    .catch(() => null);
  return (key: MessageKey) => (messages ? format(messages, key) : browser.i18n.getMessage(key));
}

/** Chunks are transport boundaries. Only a heading starts another section. */
function articleSections({ doc }: Snapshot, title: string, intro: string) {
  const sections: MarkdownSection[] = [];
  let partial: MarkdownRef["partial"] = doc.truncated
    ? "truncated"
    : (doc.restriction ?? (doc.scope === "text-fallback" ? "fallback" : undefined));
  for (const chunk of doc.chunks) {
    let text = chunk.text.trimEnd();
    const heading = /^#{1,6} (.+)/.exec(text)?.[1];
    if (!sections.length && heading?.trim() === title)
      text = text.slice(text.indexOf(heading) + heading.length).trimStart();
    if (!text) continue;
    const previous = sections.at(-1);
    if (previous && !heading) {
      previous.text += `\n\n${text}`;
      continue;
    }
    if (sections.length === 500) {
      partial = "truncated";
      break;
    }
    sections.push({
      id: chunk.id,
      title: line(heading || chunk.headings.at(-1) || intro),
      text,
      anchor: chunk.anchor,
    });
  }
  return { sections, partial };
}

async function original(
  page: PageRef,
  snapshot: Snapshot,
  parentId?: string,
  calls: CallRecord[] = [],
): Promise<MarkdownOutcome> {
  const msg = await localize();
  const { doc, documentId } = snapshot;
  const title = line(doc.title || page.title) || msg("md_untitled");
  const { sections, partial } = articleSections(snapshot, title, msg("md_intro"));
  if (!sections.length) return failed("empty");
  const name = `${filename(title)}${partial ? `-${msg("md_excerpt")}` : ""}.md`;
  const ref: MarkdownRef = {
    id: crypto.randomUUID(),
    name,
    kind: parentId ? "supplement" : "extract",
    parentId,
    partial,
    sections: sections.length,
    chars: sections.reduce((n, s) => n + s.text.length, 0),
  };
  const byline = [doc.byline, doc.published]
    .filter((value): value is string => !!value)
    .map(escapeLabel)
    .join(" · ");
  const header = headerFor(page.url, title, msg, ref, byline);
  const blob = saveDocument({
    page: { ...page, title },
    ref,
    sections,
    header,
    documentId,
    snapshotId: doc.snapshotId,
  });
  return { ok: true, ref, blob, calls };
}

function headerFor(
  url: string,
  title: string,
  msg: (key: MessageKey) => string,
  ref: MarkdownRef,
  byline?: string,
) {
  // Keep the exact URL local for document binding, not in the exported or attached source link.
  const source = new URL(url);
  const link = `${source.origin}${source.pathname.replaceAll("(", "%28").replaceAll(")", "%29")}`;
  const parts = [`# ${escapeLabel(title)}`, `[${msg("md_source")}](${link})`, byline];
  if (ref.kind === "digest") parts.push(`> ${msg("md_reader_digest")}`);
  if (ref.partial) parts.push(`> ${msg(`md_result_${ref.partial}`)}`);
  return parts.filter(Boolean).join("\n\n");
}

export async function executeMarkdown(job: MarkdownJob): Promise<MarkdownOutcome> {
  const { user, signal, target } = job;
  if (!("windowId" in user.metadata)) return failed();
  const { windowId, kind, markdown } = user.metadata;
  signal.throwIfAborted();
  if (kind === "extract") {
    const page = user.parts.find((part) => part.type === "data-page")?.data;
    if (!page) return failed("changed");
    const origin = site(page.url);
    if (!origin) return failed("no-access");
    job.onRead(origin);
    const current = async () =>
      matchesPage(await browser.tabs.get(page.tabId).catch(() => undefined), windowId, page) &&
      !signal.aborted;
    if (!(await current())) return failed("changed");
    const result = await read(page, signal, { article: true });
    if (!result.ok)
      return failed(
        result.reason === "navigated" || result.reason === "cancelled" ? "changed" : result.reason,
      );
    if (!(await current())) return failed("changed");
    return original(page, result.snapshot);
  }
  if (!target || !markdown) return failed();
  const file = await loadDocument(await job.file(markdown.id), markdown.id);
  if (!file || file.ref.kind === "digest") return failed();
  if (kind === "supplement") {
    if (file.ref.partial === "truncated") return failed("no-access");
    const expanded = await supplementDocument(file, target, signal, windowId, job.onRead);
    if (!expanded.ok) return expanded;
    return original(file.page, expanded.snapshot, file.ref.id, expanded.calls);
  }
  if (kind !== "digest" || !markdown.sections) return failed();
  const result = await digestDocument(file, markdown.sections, target, signal);
  if (!result.ok) return result;
  const msg = await localize();
  const { page, documentId, snapshotId } = file;
  const sections = result.sections.map((section) => ({
    ...section,
    text: `## ${escapeLabel(section.title)}\n\n${section.text}`,
  }));
  const ref: MarkdownRef = {
    ...file.ref,
    id: crypto.randomUUID(),
    kind,
    parentId: file.ref.id,
    name: `${file.ref.name.slice(0, -3)}-${msg("md_digest")}.md`,
    sections: sections.length,
    chars: sections.reduce((n, s) => n + s.text.length, 0),
  };
  const header = headerFor(page.url, page.title, msg, ref);
  return {
    ok: true,
    ref,
    blob: saveDocument({ ref, page, documentId, snapshotId, sections, header }),
    calls: result.calls,
  };
}
