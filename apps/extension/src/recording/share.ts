import type { Target } from "@sidesloth/llm";
import type { Row } from "./timeline";

/** Ephemeral comparison only. Never put provider settings in the recording or conversation. */
export function recipient({ provider, model, protocol }: Target): string {
  return JSON.stringify([provider.id, model.id, protocol, provider.endpoints[protocol]]);
}

function line(row: Row, index: number) {
  const {
    phase,
    segment,
    step,
    method,
    path,
    at,
    status,
    query,
    body,
    requestHeaders,
    responseHeaders,
    metrics,
  } = row;
  return `R${index + 1} ${JSON.stringify({ phase, segment, step, method, path, at, status, query, body, requestHeaders, responseHeaders, metrics })}`;
}

/** Preview and send exactly the same numbered facts, without the origin or chat identity. */
export function evidence(rows: readonly Row[], indices: readonly number[]): string {
  if (!indices.length || indices.length > 20 || new Set(indices).size !== indices.length)
    throw Error("Invalid selection");
  const text = indices
    .map((index) => {
      const row = rows[index];
      if (!row || !Number.isInteger(index)) throw Error("Missing request");
      return line(row, index);
    })
    .join("\n");
  if (text.length > 8192) throw Error("Selection too large");
  return text;
}

/** A pending request can complete between calls. Emit it again only when its status changes. */
export function increments() {
  const sent = new Map<number, Row["status"]>();
  return (rows: readonly Row[]) => {
    const lines: string[] = [];
    let length = 0;
    for (const [index, row] of rows.entries()) {
      if (sent.get(index) === row.status) continue;
      const text = line(row, index);
      if (lines.length >= 20 || length + text.length > 8100) {
        lines.push("Additional requests omitted from this step.");
        break;
      }
      length += text.length + 1;
      lines.push(text);
      sent.set(index, row.status);
    }
    return lines.join("\n") || undefined;
  };
}
