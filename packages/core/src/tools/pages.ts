// list_tabs and read_tab: which pages there are, and what they say.
import { cutToTokens, estimateTokens } from "../budget";
import type { AgentTab, AgentTabs, Source } from "../chat";
import { type Numbered, numberChunks, toCitation } from "../citations";
import { fence } from "../prompts";
import { buildIndex, retrieve } from "../retrieval";
import { packGroups } from "../summarize";
import { clock } from "../video";
import type { ReadInput } from "./table";

const MAX_LIST_CHARS = 16_000;
/** Everything one read_tab returns. It stays in the conversation, so it is kept small when made. */
const MAX_READ_TOKENS = 4000;
const PART_TOKENS = 3000;
const OUTLINE_TOKENS = 500;
/** Below this a result says too little to be worth a call. */
export const LEAST_READ_TOKENS = 1000;
export const NO_ROOM =
  "There is no room left in this answer to read more. Answer from what you have read, say what you did not get to, and that the reader can ask you to go on.";
const TRUNCATED = "\n[truncated]";
const END = "\n</page>";

export const address = (url: string) => url.split("#", 1)[0];

function visibleUrl(tab: AgentTab) {
  try {
    const url = new URL(tab.url);
    if (url.origin === "null") return url.protocol;
    return url.origin + url.pathname + (tab.access === "granted" ? url.search + url.hash : "");
  } catch {
    return "";
  }
}

export function listResult(tabs: AgentTab[]) {
  const listed: AgentTab[] = [];
  let output = "<page>";
  for (const tab of tabs) {
    const granted = tab.access === "granted";
    const url = visibleUrl(tab);
    const line = `\n${fence(JSON.stringify({ tabId: tab.tabId, title: tab.title, url, loaded: tab.loaded, granted }))}`;
    if (output.length + line.length + TRUNCATED.length + END.length > MAX_LIST_CHARS) {
      output += TRUNCATED;
      break;
    }
    listed.push(tab);
    output += line;
  }
  return { listed, output: output + END };
}

export type PageText = Exclude<Awaited<ReturnType<AgentTabs["read"]>>, string>;
/** One line a part: the headings in it, or how it starts, and its size. */
function outline(parts: Numbered[][]) {
  const lines = parts.map((part, index) => {
    const titles = new Set(part.flatMap(({ chunk }) => chunk.headings.at(-1) ?? []));
    const label = [...titles].join(" · ") || (part[0]?.chunk.text ?? "").replace(/\s+/g, " ");
    const size = part.reduce((sum, { chunk }) => sum + estimateTokens(chunk.text), 0);
    const room = Math.floor(OUTLINE_TOKENS / parts.length) - 8;
    return `${index + 1}. ${cutToTokens(fence(label), Math.min(room, 60))} (~${size} tokens)`;
  });
  return `\nContents of all parts:\n${lines.join("\n")}`;
}

export async function passages(
  { doc, documentId }: PageText,
  { tabId, part = 1, query }: ReadInput,
  sources: Source[],
  room: number,
) {
  const chunks = numberChunks([doc]);
  const groups = query ? null : packGroups(chunks, PART_TOKENS);
  const selected = groups
    ? groups[part - 1]
    : retrieve(await buildIndex(chunks), chunks, query ?? "");
  if (!selected?.length) return groups ? "No such part." : "No matching passages.";
  let output = groups && groups.length > 1 && part === 1 ? outline(groups) : "";
  let left = Math.min(room, MAX_READ_TOKENS) - estimateTokens(output) - 40;
  let shown = 0;
  for (const passage of selected) {
    const { chunk } = passage;
    // A reloaded page is another document: its passages get new numbers, or a click would look in the old one.
    const source = sources.find(
      (s) =>
        s.snapshotId === doc.snapshotId && s.chunkId === chunk.id && s.documentId === documentId,
    );
    const label = source?.label ?? sources.length + 1;
    const content = `\n[${label}] ${chunk.time ? `(${clock(chunk.time.start)}) ` : ""}${fence(chunk.text)}`;
    const size = estimateTokens(content);
    // A passage is given whole, unless it is longer than a result by itself.
    if (size > left && shown) {
      if (groups) output += TRUNCATED;
      break;
    }
    if (!source)
      sources.push({ ...toCitation({ ...passage, label }), tabId, documentId, title: doc.title });
    shown++;
    output += size > left ? cutToTokens(content, left) + TRUNCATED : content;
    left -= size;
  }
  const head = groups
    ? `Part ${part} of ${groups.length}`
    : `Showing the best ${shown} of ${selected.length} passages`;
  return `${head}\n<page>${output}${END}`;
}
