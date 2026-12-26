import type { Row } from "./timeline";

type Summary = { method: string; path: string; count: number; first: number };
type Change = {
  source: "body" | "query";
  key: string;
  before: string | number;
  after: string | number;
};

export function summarize(rows: readonly Row[]): Summary[] {
  const groups = new Map<string, Summary>();
  for (const [first, { method, path }] of rows.entries()) {
    const key = `${method} ${path}`;
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { method, path, first, count: 1 });
  }
  return [...groups.values()];
}

export function changes(rows: readonly Row[], index: number): Change[] {
  const result: Change[] = [];
  const row = rows[index];
  if (!row || row.path.includes(":redacted")) return result;
  for (let i = index - 1; i >= 0; i--) {
    const previous = rows[i];
    if (previous?.method !== row.method || previous.path !== row.path) continue;
    for (const source of ["body", "query"] as const) {
      for (const [key, after] of Object.entries(row[source] ?? {})) {
        const before = previous[source]?.[key];
        if (before !== undefined && before !== after) result.push({ source, key, before, after });
      }
    }
    break;
  }
  return result;
}
