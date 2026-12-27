// Turns the extractor's cleaned HTML (or a raw subtree) into a flat list of
// blocks: headings, paragraphs, list items, quotes, code and tables, each as
// Markdown plus the plain text a highlight can find on the page. Form
// controls are never read, so typed values and passwords stay out.
export type Block =
  | { kind: "heading"; level: number; plain: string }
  | { kind: "text"; markdown: string; plain: string; code?: true };

/** Elements whose content is never read. */
export const SKIPPED = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "math",
  "canvas",
  "iframe",
  "frame",
  "object",
  "embed",
  "img",
  "picture",
  "video",
  "audio",
  "source",
  "track",
  "map",
  "head",
  "input",
  "textarea",
  "select",
  "option",
  "optgroup",
  "datalist",
  "button",
  "output",
  "meter",
  "progress",
]);

export const SKIPPED_SELECTOR = [...SKIPPED].join(",");

export const BLOCKS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "center",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "menu",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

export const BLOCK_SELECTOR = [...BLOCKS].join(",");

const HEADING = /^h([1-6])$/;
const TABLE_GROUP_CHARS = 1500;

export const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

type Inline = { markdown: string; plain: string };

function inline(nodes: Node | readonly Node[]): Inline {
  let markdown = "";
  let plain = "";
  const visit = (current: Node) => {
    if (current.nodeType === 3) {
      const text = current.nodeValue ?? "";
      markdown += text;
      plain += text;
      return;
    }
    if (current.nodeType !== 1) return;
    const element = current as Element;
    const name = element.localName;
    if (SKIPPED.has(name)) return;
    if (name === "br") {
      markdown += " ";
      plain += " ";
      return;
    }
    if (name === "code" || name === "kbd" || name === "samp") {
      const text = collapse(element.textContent ?? "");
      if (text) {
        markdown += ` \`${text}\` `;
        plain += ` ${text} `;
      }
      return;
    }
    const spaced = BLOCKS.has(name);
    if (spaced) {
      markdown += " ";
      plain += " ";
    }
    for (const child of Array.from(element.childNodes)) visit(child);
    if (spaced) {
      markdown += " ";
      plain += " ";
    }
  };
  for (const child of "nodeType" in nodes ? Array.from(nodes.childNodes) : nodes) visit(child);
  return { markdown: collapse(markdown).replace(/` +([,.;:!?)])/g, "`$1"), plain: collapse(plain) };
}

function tableBlocks(table: Element, out: Block[]) {
  const rows = Array.from(table.querySelectorAll("tr")).filter(
    (row) => row.closest("table") === table,
  );
  const cells = rows
    .map((row) =>
      Array.from(row.children)
        .filter((cell) => cell.localName === "td" || cell.localName === "th")
        .map((cell) => inline(cell)),
    )
    .filter((row) => row.some((cell) => cell.plain));
  if (!cells.length) return;
  const width = Math.max(...cells.map((row) => row.length));
  const line = (row: Inline[]) =>
    `| ${Array.from({ length: width }, (_, i) => (row[i]?.markdown ?? "").replaceAll("|", "|")).join(" | ")} |`;
  const [header = [], ...body] = cells;
  const head = `${line(header)}\n|${" --- |".repeat(width)}`;
  let group: Inline[][] = [];
  let first = true;
  const flush = () => {
    const markdown = [head, ...group.map(line)].join("\n");
    // Every group repeats the header in its Markdown, but on the page the
    // header only sits next to the first group's rows.
    const shown = first ? [header, ...group] : group;
    const plain = collapse(shown.map((row) => row.map((cell) => cell.plain).join(" ")).join(" "));
    out.push({ kind: "text", markdown, plain });
    group = [];
    first = false;
  };
  let size = head.length;
  for (const row of body) {
    const length = line(row).length;
    if (group.length && size + length > TABLE_GROUP_CHARS) {
      flush();
      size = head.length;
    }
    group.push(row);
    size += length + 1;
  }
  if (group.length || !body.length) flush();
}

function listBlocks(list: Element, depth: number, prefix: string, out: Block[]) {
  const ordered = list.localName === "ol";
  let number = Number(list.getAttribute("start") ?? 1) || 1;
  for (const item of Array.from(list.children)) {
    if (item.localName !== "li") continue;
    const nested: Element[] = [];
    const own: Node[] = [];
    for (const child of Array.from(item.childNodes)) {
      if (child.nodeType === 1 && ["ul", "ol"].includes((child as Element).localName)) {
        nested.push(child as Element);
      } else {
        own.push(child);
      }
    }
    const text = inline(own);
    if (text.plain) {
      const marker = ordered ? `${number}.` : "-";
      out.push({
        kind: "text",
        markdown: `${prefix}${"  ".repeat(depth)}${marker} ${text.markdown}`,
        plain: text.plain,
      });
    }
    number++;
    for (const child of nested) listBlocks(child, depth + 1, prefix, out);
  }
}

function walk(root: Element, prefix: string, out: Block[]) {
  let pending: Node[] = [];
  const flush = () => {
    if (!pending.length) return;
    const text = inline(pending);
    pending = [];
    if (text.plain) out.push({ kind: "text", markdown: prefix + text.markdown, plain: text.plain });
  };
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 3) {
      pending.push(child);
      continue;
    }
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    const name = element.localName;
    if (SKIPPED.has(name)) continue;
    if (!BLOCKS.has(name)) {
      pending.push(element);
      continue;
    }
    flush();
    const heading = HEADING.exec(name);
    if (heading) {
      const plain = inline(element).plain;
      if (plain) out.push({ kind: "heading", level: Number(heading[1]), plain });
    } else if (name === "p" || name === "dt" || name === "dd" || name === "summary") {
      const text = inline(element);
      if (text.plain)
        out.push({ kind: "text", markdown: prefix + text.markdown, plain: text.plain });
    } else if (name === "ul" || name === "ol" || name === "menu") {
      listBlocks(element, 0, prefix, out);
    } else if (name === "pre") {
      const code = (element.textContent ?? "").replace(/\s+$/, "");
      if (code.trim()) {
        out.push({
          kind: "text",
          markdown: `${prefix}\`\`\`\n${code}\n\`\`\``,
          plain: collapse(code),
          code: true,
        });
      }
    } else if (name === "table") {
      tableBlocks(element, out);
    } else if (name === "blockquote") {
      walk(element, `${prefix}> `, out);
    } else if (name !== "hr") {
      walk(element, prefix, out);
    }
  }
  flush();
}

export function toBlocks(root: Element): Block[] {
  const out: Block[] = [];
  walk(root, "", out);
  return out;
}

export function headingBlock(element: Element): Block | null {
  const heading = HEADING.exec(element.localName);
  if (!heading) return null;
  const plain = collapse(element.textContent ?? "");
  return plain ? { kind: "heading", level: Number(heading[1]), plain } : null;
}
