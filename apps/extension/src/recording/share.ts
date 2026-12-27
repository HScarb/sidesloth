import type { Target } from "@sidesloth/llm";
import type { NetworkRow } from "../network/snapshot";
import type { Field, Row } from "./timeline";

/** Ephemeral comparison only. Never put provider settings in the recording or conversation. */
export function recipient({ provider, model, protocol }: Target): string {
  return JSON.stringify([provider.id, model.id, protocol, provider.endpoints[protocol]]);
}

export const maxEvidenceRows = 20;
const maxChars = 8192;

function rawLine(row: Row | NetworkRow, index: number, startOrigin: string) {
  const json = JSON.stringify({
    origin: row.origin ?? startOrigin,
    phase: row.phase,
    segment: row.segment,
    step: row.step,
    method: row.method,
    path: row.path,
    at: row.at,
    status: row.status,
    query: row.query,
    body: row.body,
    requestHeaders: row.requestHeaders,
    responseHeaders: row.responseHeaders,
    metrics: row.metrics,
  });
  return `R${index + 1} ${json}`;
}

// Literal page and recording tags cannot close the model's data fence.
const escapeLine = (line: string) => line.replaceAll("<", "\\u003c");

/** The detail pane can inspect even a request too large to send. */
export function evidenceLine(row: Row | NetworkRow, index: number, startOrigin: string): string {
  return escapeLine(rawLine(row, index, startOrigin));
}

function* selectedLines<T>(
  rows: readonly T[],
  indices: readonly number[],
  serialize: (row: T, index: number) => string,
) {
  if (!indices.length || new Set(indices).size !== indices.length) throw Error("Invalid selection");
  for (const index of indices) {
    const row = rows[index];
    if (!row || !Number.isInteger(index)) throw Error("Missing request");
    const raw = serialize(row, index);
    // Don't expand a multi-MiB field when even the unescaped line is over budget.
    const line = raw.length > maxChars ? null : escapeLine(raw);
    yield { index, line: line && line.length <= maxChars ? line : null };
  }
}

/** Keep only original indices; the UI materializes just the batch being reviewed. */
export function evidenceBatches(
  rows: readonly Row[],
  indices: readonly number[],
  startOrigin: string,
) {
  return batch(selectedLines(rows, indices, (row, i) => rawLine(row, i, startOrigin)));
}

function batch(lines: ReturnType<typeof selectedLines>) {
  const batches: number[][] = [];
  const oversized: number[] = [];
  let length = 0;
  for (const { index, line } of lines) {
    if (line === null) {
      oversized.push(index);
      continue;
    }
    const last = batches.at(-1);
    if (!last || last.length === maxEvidenceRows || length + 1 + line.length > maxChars) {
      batches.push([index]);
      length = line.length;
    } else {
      last.push(index);
      length += 1 + line.length;
    }
  }
  return { batches, oversized };
}

/** The preview and the worker rebuild the same lines, even after archive validation. */
export function evidence(rows: readonly Row[], indices: readonly number[], startOrigin: string) {
  return join(
    indices,
    selectedLines(rows, indices, (row, i) => rawLine(row, i, startOrigin)),
  );
}

export const networkFields = [
  "query",
  "body",
  "requestHeaders",
  "responseHeaders",
  "metrics",
] as const satisfies readonly Field[];

export function networkValue(row: NetworkRow | undefined, field: Field) {
  const value = row?.[field];
  return typeof value === "object" && "unavailable" in value ? undefined : value;
}

// Snapshot rows have already been filtered locally. Only project fields chosen for this batch.
function networkLines(
  rows: readonly NetworkRow[],
  indices: readonly number[],
  fields: readonly Field[],
) {
  const chosen = networkFields.filter((field) => fields.includes(field));
  if (chosen.length !== fields.length || indices.some((i, n) => i <= (indices[n - 1] ?? -1)))
    throw Error("Invalid selection");
  return selectedLines(rows, indices, (row, i) => {
    const { origin, method, path, status } = row;
    const data: Record<string, unknown> = { origin, method, path, status };
    for (const field of chosen) data[field] = networkValue(row, field);
    return `R${i + 1} ${JSON.stringify(data)}`;
  });
}

export function networkBatches(
  rows: readonly NetworkRow[],
  indices: readonly number[],
  fields: readonly Field[],
) {
  return batch(networkLines(rows, indices, fields));
}

export function networkEvidence(
  rows: readonly NetworkRow[],
  indices: readonly number[],
  fields: readonly Field[],
): string {
  return join(indices, networkLines(rows, indices, fields));
}

function join(indices: readonly number[], lines: ReturnType<typeof selectedLines>) {
  if (indices.length > maxEvidenceRows) throw Error("Invalid selection");
  let text = "";
  for (const { line } of lines) {
    if (line === null) throw Error("Selection too large");
    text += text ? `\n${line}` : line;
    if (text.length > maxChars) throw Error("Selection too large");
  }
  return text;
}

/** A pending request can complete between calls. Emit it again only when its status changes. */
export function increments() {
  const sent = new Map<number, Row["status"]>();
  return (rows: readonly Row[]) => {
    const lines: string[] = [];
    for (const [i, { method, status, step, segment }] of rows.entries()) {
      if (sent.get(i) === status) continue;
      if (lines.length >= 20) {
        lines.push("Additional requests omitted from this step.");
        break;
      }
      // Recording consent covers progress, never the contents of a request.
      lines.push(`R${i + 1} ${JSON.stringify({ method, status, step, segment })}`);
      sent.set(i, status);
    }
    return lines.length ? [`Requests: ${rows.length}`, ...lines].join("\n") : undefined;
  };
}
