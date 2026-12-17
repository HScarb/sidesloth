// A small Markdown parser for model answers: headings, paragraphs, nested
// lists, quotes, fenced code, tables and rules; inline code, strong,
// emphasis and links. It never produces HTML: raw HTML stays text. An
// unfinished fence while streaming is treated as code to the end, so the
// tail of a stream renders sensibly before it is complete.
export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong" | "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export type ListItem = { inline: Inline[]; children: Block[] };

export type Block =
  | { type: "heading"; level: number; inline: Inline[] }
  | { type: "paragraph"; inline: Inline[] }
  | { type: "code"; text: string }
  | { type: "list"; ordered: boolean; items: ListItem[] }
  | { type: "quote"; children: Block[] }
  | { type: "table"; header: Inline[][]; rows: Inline[][][] }
  | { type: "rule" };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const BULLET = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  const push = (node: Inline) => {
    if (plain) out.push({ type: "text", text: plain });
    plain = "";
    out.push(node);
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const char = text[i] as string;
    if (char === "\\" && i + 1 < text.length) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        push({ type: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    const link = /^!?\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/.exec(rest);
    if (link) {
      const [whole, label = "", href = ""] = link;
      // Images are never loaded; they show as their alt text.
      if (whole.startsWith("!")) plain += label ? `[${label}]` : "";
      else push({ type: "link", href, children: parseInline(label) });
      i += whole.length;
      continue;
    }
    const strong = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest);
    if (strong) {
      push({ type: "strong", children: parseInline(strong[2] ?? "") });
      i += strong[0].length;
      continue;
    }
    const em = /^(\*|_)(?=\S)([\s\S]*?\S)\1(?!\1)/.exec(rest);
    if (em && !(char === "_" && /\w/.test(text[i - 1] ?? ""))) {
      push({ type: "em", children: parseInline(em[2] ?? "") });
      i += em[0].length;
      continue;
    }
    plain += char;
    i++;
  }
  if (plain) out.push({ type: "text", text: plain });
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => parseInline(cell.trim().replaceAll("\\|", "|")));

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = BULLET.exec(lines[start] ?? "");
  const indent = first?.[1]?.length ?? 0;
  const ordered = /\d/.test(first?.[2] ?? "");
  const items: ListItem[] = [];
  let i = start;
  while (i < lines.length) {
    const match = BULLET.exec(lines[i] ?? "");
    if (!match || (match[1]?.length ?? 0) !== indent || /\d/.test(match[2] ?? "") !== ordered)
      break;
    let text = match[3] ?? "";
    const nested: string[] = [];
    i++;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (!line.trim()) break;
      const inner = BULLET.exec(line);
      const deeper = (line.match(/^\s*/)?.[0].length ?? 0) > indent;
      if (inner && !deeper) break;
      if (deeper && (inner || nested.length)) nested.push(line);
      else if (!inner && !HEADING.test(line) && !FENCE.test(line)) text += ` ${line.trim()}`;
      else break;
      i++;
    }
    items.push({ inline: parseInline(text), children: nested.length ? parseBlocks(nested) : [] });
    while (i < lines.length && !(lines[i] ?? "").trim() && BULLET.exec(lines[i + 1] ?? "")) i++;
  }
  return { block: { type: "list", ordered, items }, next: i };
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    if (FENCE.test(line)) {
      const marker = FENCE.exec(line)?.[1] ?? "```";
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(marker))
        body.push(lines[i++] ?? "");
      i++;
      blocks.push({ type: "code", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1]?.length ?? 1,
        inline: parseInline(heading[2] ?? ""),
      });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }
    if (BULLET.test(line)) {
      const { block, next } = parseList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? ""))
        quoted.push(QUOTE.exec(lines[i++] ?? "")?.[1] ?? "");
      blocks.push({ type: "quote", children: parseBlocks(quoted) });
      continue;
    }
    if (line.includes("|") && TABLE_SEPARATOR.test(lines[i + 1] ?? "")) {
      const header = cells(line);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim())
        rows.push(cells(lines[i++] ?? ""));
      blocks.push({ type: "table", header, rows });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length) {
      const next = lines[i] ?? "";
      if (
        !next.trim() ||
        HEADING.test(next) ||
        FENCE.test(next) ||
        BULLET.test(next) ||
        QUOTE.test(next)
      )
        break;
      paragraph.push(next.trim());
      i++;
    }
    blocks.push({ type: "paragraph", inline: parseInline(paragraph.join(" ")) });
  }
  return blocks;
}

export function parseMarkdown(text: string): Block[] {
  return parseBlocks(text.replace(/\r\n?/g, "\n").split("\n"));
}
