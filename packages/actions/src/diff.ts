/**
 * What an action changed, as the lines that came and went. The edit script is
 * adapted from nanobrowser src/browser-control/core/perception/diff.ts at
 * 09ffdf4, Apache-2.0. Changed: compares a near view with a wide one, so that
 * lines which only moved on or off the screen are not reported.
 */
import type { ViewLine } from "./types";

/** "+ line" came, "- line" went, "= line" is simply there. In page order. */
export type Change = `${"+" | "-" | "="} ${string}`;

/** Within a screen of what the reader sees: what the model is shown. */
export const NEAR = 1;

function countOf(lines: readonly ViewLine[]) {
  const counts = new Map<string, number>();
  for (const [text] of lines) counts.set(text, (counts.get(text) ?? 0) + 1);
  return counts;
}

/** Lines that are nowhere in the other view, however often they repeat there. */
function missing(lines: readonly ViewLine[], other: readonly ViewLine[]) {
  const left = countOf(other);
  return lines.flatMap(([text, far]) => {
    const count = left.get(text) ?? 0;
    left.set(text, count - 1);
    return count > 0 || far > NEAR ? [] : [text];
  });
}

export function changesBetween(before: readonly ViewLine[], after: readonly ViewLine[]): Change[] {
  return [
    ...missing(before, after).map((text): Change => `- ${text}`),
    ...missing(after, before).map((text): Change => `+ ${text}`),
  ];
}

/** Two steps' changes as one: what the first added and the second took away never happened. */
export function merge(first: readonly Change[], second: readonly Change[]): Change[] {
  const result = [...first];
  for (const change of second) {
    const undone = `${change[0] === "+" ? "-" : "+"} ${change.slice(2)}` as Change;
    const at = result.indexOf(undone);
    if (at < 0) result.push(change);
    else result.splice(at, 1);
  }
  return result;
}

const refOf = (change: string) => /^. (?:row: )?\[([a-z]+\d+)\]/.exec(change)?.[1];

/** One line per control: "~" for one that is still there and reads differently now. */
export function render(changes: readonly Change[]): string[] {
  const added = new Set(changes.flatMap((c) => (c[0] === "+" ? (refOf(c) ?? []) : [])));
  const removed = new Set(changes.flatMap((c) => (c[0] === "-" ? (refOf(c) ?? []) : [])));
  return changes.flatMap((change) => {
    const ref = refOf(change);
    if (change[0] === "=" || !ref || !added.has(ref) || !removed.has(ref)) return [change];
    return change[0] === "+" ? [`~${change.slice(1)}`] : [];
  });
}
