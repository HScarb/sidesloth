// What both caption readers share: waiting for the player, one retry, and
// dropping lines that only name a sound.
import type { Cue } from "./types";

const POLL_MS = 100;

/** Checks at once and then every 100 ms; undefined when the time runs out. */
export async function poll<T>(check: () => T | undefined, ms: number): Promise<T | undefined> {
  for (const end = Date.now() + ms; ; ) {
    const found = check();
    if (found !== undefined || Date.now() >= end) return found;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The body, or null. Lost connections, 5xx and empty bodies get one more try; refusals do not. */
export async function download(fetch: Fetch, url: string, init: RequestInit = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await fetch(url, init).catch(() => null);
    if (answer?.ok) {
      const body = await answer.text().catch(() => "");
      if (body) return body;
    } else if (answer && answer.status < 500) return null;
  }
  return null;
}

/** [Music], (掌声), ♪ and the like. */
const SOUNDS = /\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|[♪♫♬\s]/g;

export function toCue(start: number, end: number, raw: string): Cue[] {
  const text = raw.replace(/\s+/g, " ").trim();
  return text.replace(SOUNDS, "") ? [{ start, end: Math.max(start, end), text }] : [];
}

export function parseUrl(address: string, base?: string): URL | null {
  try {
    return new URL(address, base);
  } catch {
    return null;
  }
}
