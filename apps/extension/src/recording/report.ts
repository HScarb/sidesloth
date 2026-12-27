import type { Row } from "./timeline";

export type Endpoint = Pick<Row, "origin" | "method" | "path">;
type Summary = Endpoint & { count: number; first: number };
type Value = string | number | boolean | null;
type Change = { source: "body" | "query"; key: string; before: Value; after: Value };

export function summarize(rows: readonly Row[]): Summary[] {
  const groups = new Map<string, Summary>();
  for (const [first, { origin, method, path }] of rows.entries()) {
    const key = `${origin ?? ""} ${method} ${path}`;
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { origin, method, path, first, count: 1 });
  }
  return [...groups.values()];
}

function property(key: string, parent = "") {
  if (!/^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(key)) return `${parent}[${JSON.stringify(key)}]`;
  return parent ? `${parent}.${key}` : key;
}

// Parse only the two visible calls for comparison. Never rewrite the stored values.
function parameters(row: Row, source: Change["source"]) {
  const values = new Map<string, Value[]>();
  if (row.format === undefined) {
    for (const [key, value] of Object.entries(row[source] ?? {})) values.set(key, [value]);
    return values;
  }
  const data = row[source];
  if (typeof data === "string" && source === "body") {
    function visit(value: unknown, path: string, depth: number) {
      if (depth > 16 || path.length > 512) return;
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value))
      ) {
        values.set(path || "$", [value]);
      } else if (Array.isArray(value)) {
        for (const [i, item] of value.entries()) visit(item, `${path}[${i}]`, depth + 1);
      } else if (typeof value === "object") {
        for (const [key, item] of Object.entries(value))
          visit(item, property(key, path), depth + 1);
      }
    }
    try {
      visit(JSON.parse(data), "", 0);
    } catch {
      // Plain text or invalid JSON has no known parameter names.
    }
  } else if (typeof data === "string" || Array.isArray(data)) {
    for (const [name, value] of typeof data === "string" ? new URLSearchParams(data) : data) {
      const key = property(name);
      const group = values.get(key);
      if (group) group.push(value);
      else values.set(key, [value]);
    }
  }
  return values;
}

export function changes(rows: readonly Row[], index: number): Change[] {
  const result: Change[] = [];
  const row = rows[index];
  if (!row || (row.format === undefined && row.path.includes(":redacted"))) return result;
  for (let i = index - 1; i >= 0; i--) {
    const previous = rows[i];
    if (
      previous?.method !== row.method ||
      previous.origin !== row.origin ||
      previous.path !== row.path
    )
      continue;
    if (row.format !== previous.format) break;
    for (const source of ["body", "query"] as const) {
      if (previous[source] === row[source] || typeof previous[source] !== typeof row[source])
        continue;
      const prior = parameters(previous, source);
      for (const [name, group] of parameters(row, source)) {
        const old = prior.get(name);
        if (!old) continue;
        for (const [n, after] of group.entries()) {
          const before = old[n];
          if (before === undefined || before === after) continue;
          const key = old.length > 1 || group.length > 1 ? `${name}[${n}]` : name;
          result.push({ source, key, before, after });
        }
      }
    }
    break;
  }
  return result;
}
