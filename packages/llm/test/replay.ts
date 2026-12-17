// A fetch that replays saved provider responses byte for byte, in small
// chunks so SSE events straddle chunk boundaries, and records every request.
import { readFileSync } from "node:fs";

export const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

export const errorBody = (status: number) =>
  JSON.stringify((JSON.parse(fixture("errors.json")) as Record<string, unknown>)[String(status)]);

export type Reply = {
  status?: number;
  body: string;
  headers?: Record<string, string>;
  /** Error the body stream after this many bytes, like a dropped connection. */
  cutAfter?: number;
  /** Awaited before each chunk, so a test can hold the stream open. */
  gate?: () => Promise<void>;
};

export type Recorded = { url: string; init: RequestInit; body: Record<string, unknown> };

export function replay(...replies: Reply[]) {
  const requests: Recorded[] = [];
  const fetchFn = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const reply = replies[Math.min(requests.length, replies.length - 1)];
    if (!reply) throw new Error("no reply scripted");
    requests.push({
      url: String(input),
      init,
      body: JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>,
    });
    const bytes = new TextEncoder().encode(reply.body);
    const limit = reply.cutAfter ?? bytes.length;
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await reply.gate?.();
        if (init.signal?.aborted) {
          controller.error(init.signal.reason);
          return;
        }
        if (offset >= limit) {
          if (reply.cutAfter !== undefined) controller.error(new TypeError("network error"));
          else controller.close();
          return;
        }
        const end = Math.min(offset + 37, limit);
        controller.enqueue(bytes.slice(offset, end));
        offset = end;
      },
    });
    const status = reply.status ?? 200;
    const sse = status === 200;
    return new Response(body, {
      status,
      headers: {
        "content-type": sse ? "text/event-stream" : "application/json",
        ...reply.headers,
      },
    });
  };
  return { fetch: fetchFn as typeof fetch, requests };
}
