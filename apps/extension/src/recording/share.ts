import type { Target } from "@sidesloth/llm";
import type { Row } from "./timeline";

/** Ephemeral comparison only. Never put provider settings in the recording or conversation. */
export function recipient({ provider, model, protocol }: Target): string {
  return JSON.stringify([provider.id, model.id, protocol, provider.endpoints[protocol]]);
}

/** The preview and the worker rebuild the same lines, even after archive validation. */
export function evidence(rows: readonly Row[], indices: readonly number[], startOrigin: string) {
  if (!indices.length || indices.length > 20 || new Set(indices).size !== indices.length)
    throw Error("Invalid selection");
  let text = "";
  for (const index of indices) {
    const row = rows[index];
    if (!row || !Number.isInteger(index)) throw Error("Missing request");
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
    if (json.length + text.length > 8192) throw Error("Selection too large");
    // Literal page and recording tags cannot close the model's data fence.
    text += `${text ? "\n" : ""}R${index + 1} ${json.replaceAll("<", "\\u003c")}`;
    if (text.length > 8192) throw Error("Selection too large");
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
