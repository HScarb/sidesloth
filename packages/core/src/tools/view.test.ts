import type { ViewLine } from "@sidesloth/actions";
import { expect, test } from "vitest";
import { estimateTokens } from "../budget";
import { MAX_VIEW_TOKENS, renderView } from "./view";

const view = (lines: ViewLine[]) => ({
  url: "https://page.test/",
  title: "Orders",
  screen: [2, 9] as [number, number],
  above: 4,
  below: 0,
  lines,
});

test("a long page is cut to the limit, furthest lines first, in page order, and says so", () => {
  const lines = Array.from(
    { length: 400 },
    (_, i): ViewLine => [`row: ${i} 订单编号和客户名称都在这一行`, Math.abs(i - 200) / 100],
  );
  const text = renderView(view(lines), 7);
  expect(estimateTokens(text)).toBeLessThanOrEqual(MAX_VIEW_TOKENS);
  const shown = [...text.matchAll(/^row: (\d+)/gm)].map((m) => Number(m[1]));
  expect(shown).toContain(200);
  expect(shown).not.toContain(0);
  expect(shown).toEqual([...shown].sort((a, b) => a - b));
  expect(text).toContain(`(${400 - shown.length} lines further away, not shown.`);
  expect(text).toContain("(4 controls above, not shown.");
  expect(estimateTokens(renderView(view(lines), 7, 1200))).toBeLessThanOrEqual(1200);
});
