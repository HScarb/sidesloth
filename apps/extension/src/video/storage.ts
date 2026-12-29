// Video settings and finished summaries, both in chrome.storage.local.
// Content scripts cannot read them (access level TRUSTED_CONTEXTS).
import { browser } from "wxt/browser";
import * as z from "zod/mini";

export const VIDEO_SETTINGS_KEY = "video-settings";
const SUMMARIES_KEY = "video-summaries";
const MAX_SUMMARIES = 100;

const settingsSchema = z.object({
  /** Summarize when a YouTube or Bilibili video is opened. */
  auto: z.boolean(),
  youtube: z.boolean(),
  bilibili: z.boolean(),
  x: z.catch(z.boolean(), false),
});
export type VideoSettings = z.infer<typeof settingsSchema>;
const DEFAULTS: VideoSettings = { auto: true, youtube: true, bilibili: true, x: false };

const summarySchema = z.object({
  key: z.string(),
  text: z.string(),
  model: z.string(),
  /** Older results can still be read but cannot identify what the reader saw. */
  revision: z.optional(z.string()),
  /** BCP 47; missing in summaries saved before it was kept. */
  lang: z.optional(z.string()),
});
export type VideoSummary = z.infer<typeof summarySchema>;

/** A damaged value never starts sending captions on its own. */
export function parseVideoSettings(value: unknown): VideoSettings {
  if (value === undefined) return DEFAULTS;
  return settingsSchema.safeParse(value).data ?? { ...DEFAULTS, auto: false };
}

const get = async (key: string) => (await browser.storage.local.get(key))[key];

export const loadVideoSettings = async () => parseVideoSettings(await get(VIDEO_SETTINGS_KEY));

let queue: Promise<unknown> = Promise.resolve();
/** Every write reads the latest value first, one after another. */
function serial<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

export const updateVideoSettings = (change: Partial<VideoSettings>) =>
  serial(async () => {
    const next = { ...(await loadVideoSettings()), ...change };
    await browser.storage.local.set({ [VIDEO_SETTINGS_KEY]: next });
  });

export function watchVideoSettings(callback: (settings: VideoSettings) => void): () => void {
  const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    const change = area === "local" ? changes[VIDEO_SETTINGS_KEY] : undefined;
    if (change) callback(parseVideoSettings(change.newValue));
  };
  browser.storage.onChanged.addListener(changed);
  return () => browser.storage.onChanged.removeListener(changed);
}

/** Least recently used first. */
const loadSummaries = async () =>
  z.array(summarySchema).safeParse(await get(SUMMARIES_KEY)).data ?? [];

const saveLast = async (rest: VideoSummary[], last: VideoSummary) => {
  await browser.storage.local.set({ [SUMMARIES_KEY]: [...rest, last].slice(-MAX_SUMMARIES) });
};

export const findSummary = (key: string) =>
  serial(async () => {
    const all = await loadSummaries();
    const found = all.find((summary) => summary.key === key);
    if (found && found !== all.at(-1)) {
      await saveLast(
        all.filter((summary) => summary !== found),
        found,
      );
    }
    return found;
  });

/** A panel can verify a version, but only the background may rewrite the LRU. */
export async function readSummaryVersion(key: string, revision: string) {
  return (await loadSummaries()).find((item) => item.key === key && item.revision === revision);
}

export const saveSummary = (summary: Omit<VideoSummary, "revision">) =>
  serial(async () => {
    const all = await loadSummaries();
    const revision = crypto.randomUUID();
    await saveLast(
      all.filter(({ key }) => key !== summary.key),
      { ...summary, revision },
    );
    return revision;
  });

export const clearSummaries = () => serial(() => browser.storage.local.remove(SUMMARIES_KEY));
