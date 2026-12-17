import { expect, test } from "vitest";
import { parseInline, parseMarkdown } from "./markdown-parse";

test("blocks: headings, lists with nesting, code, quotes, tables and rules", () => {
  const blocks = parseMarkdown(
    [
      "## Key points",
      "",
      "- First [1](cite:1)",
      "  - nested detail",
      "- Second **bold**",
      "",
      "1. one",
      "2. two",
      "",
      "> quoted line",
      "",
      "| A | B |",
      "| --- | --- |",
      "| x \\| y | `z` |",
      "",
      "---",
      "```js",
      "const a = 1;",
      "```",
      "Tail paragraph",
      "continues here.",
    ].join("\n"),
  );
  expect(blocks.map((b) => b.type)).toEqual([
    "heading",
    "list",
    "list",
    "quote",
    "table",
    "rule",
    "code",
    "paragraph",
  ]);
  expect(blocks[1]).toEqual({
    type: "list",
    ordered: false,
    items: [
      {
        inline: [
          { type: "text", text: "First " },
          { type: "link", href: "cite:1", children: [{ type: "text", text: "1" }] },
        ],
        children: [
          {
            type: "list",
            ordered: false,
            items: [{ inline: [{ type: "text", text: "nested detail" }], children: [] }],
          },
        ],
      },
      {
        inline: [
          { type: "text", text: "Second " },
          { type: "strong", children: [{ type: "text", text: "bold" }] },
        ],
        children: [],
      },
    ],
  });
  expect(blocks[2]).toMatchObject({ type: "list", ordered: true });
  expect(blocks[4]).toEqual({
    type: "table",
    header: [[{ type: "text", text: "A" }], [{ type: "text", text: "B" }]],
    rows: [[[{ type: "text", text: "x | y" }], [{ type: "code", text: "z" }]]],
  });
  expect(blocks[6]).toEqual({ type: "code", text: "const a = 1;" });
  expect(blocks[7]).toEqual({
    type: "paragraph",
    inline: [{ type: "text", text: "Tail paragraph continues here." }],
  });
});

test("an unfinished fence while streaming is code to the end", () => {
  expect(parseMarkdown("Intro\n```\nline 1\nline 2")).toEqual([
    { type: "paragraph", inline: [{ type: "text", text: "Intro" }] },
    { type: "code", text: "line 1\nline 2" },
  ]);
});

test("images are never loaded and raw HTML stays text", () => {
  expect(parseInline("![chart](https://x.test/a.png) <img src=x onerror=alert(1)>")).toEqual([
    { type: "text", text: "[chart] <img src=x onerror=alert(1)>" },
  ]);
});

test("inline: escapes, code spans, emphasis, and snake_case is not emphasis", () => {
  expect(parseInline("a \\*b\\* `c*d` *e* snake_case_name")).toEqual([
    { type: "text", text: "a *b* " },
    { type: "code", text: "c*d" },
    { type: "text", text: " " },
    { type: "em", children: [{ type: "text", text: "e" }] },
    { type: "text", text: " snake_case_name" },
  ]);
});
