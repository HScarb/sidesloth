import { translateBatch } from "@sidesloth/core";
import { contextWindowOf, endpointOf, type Target } from "@sidesloth/llm";
import { type ModelRef, resolveTarget } from "@sidesloth/llm/settings";
import { type Browser, browser } from "wxt/browser";
import * as z from "zod/mini";
import { loadModelFacts, withFacts } from "../platform/model-facts";
import { site, withDeadline } from "../platform/page-access";
import { loadPreferences, outputLang } from "../platform/preferences";
import { loadProviders, loadTarget } from "../platform/settings";
import {
  loadTranslationSettings,
  watchTranslationSettings,
} from "../platform/translation-settings";
import { guardedLlm } from "../runtime/execute";
import { errorMessage } from "../ui/errors";
import {
  BATCH_CHARS,
  BATCH_SIZE,
  type Batch,
  MAX_PASSAGE,
  type PageTranslation,
  REVOKE_TRANSLATION,
  type Reply,
  type Start,
} from "./protocol";
import { createQueue } from "./queue";

const EPOCH = "translation:revoked";
const batch: z.ZodMiniType<Batch> = z.object({
  ref: z.object({ provider: z.string(), model: z.string() }),
  language: z.string().check(z.regex(/^[a-zA-Z0-9-]{1,40}$/)),
  stamp: z.string(),
  texts: z.array(z.string().check(z.minLength(1), z.maxLength(MAX_PASSAGE))).check(
    z.minLength(1),
    z.maxLength(BATCH_SIZE),
    z.refine((texts) => texts.length === 1 || texts.join("").length <= BATCH_CHARS),
  ),
});

async function pinned(ref: ModelRef) {
  const providers = await loadProviders();
  if (providers.status !== "ok") return null;
  await loadModelFacts();
  return resolveTarget(providers.value, { selected: ref, effort: {} }, withFacts);
}

// A new endpoint under the same provider id is a different recipient. A grant
// revoked and later restored must not bring a sleeping document back to life.
async function stamp(target: Target) {
  const epoch = (await browser.storage.session.get(EPOCH))[EPOCH];
  const identity = JSON.stringify([
    target.provider.id,
    target.model.id,
    target.protocol,
    endpointOf(target),
    epoch,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

async function settings(): Promise<Start> {
  const options = await loadTranslationSettings();
  if (!options) return { destination: null, error: "error_settings_unreadable" };
  const { model } = options;
  const choice =
    model === "follow"
      ? await loadTarget()
      : ({ status: "ok", target: await pinned(model) } as const);
  if (choice.status !== "ok") return { destination: null, error: "error_settings_unreadable" };
  const target = choice.target;
  if (!target)
    return {
      destination: null,
      error: model === "follow" ? "error_no_provider" : "translate_unavailable",
    };
  const language =
    options.language === "answer" ? outputLang(await loadPreferences()).tag : options.language;
  const ref = { provider: target.provider.id, model: target.model.id };
  return { destination: { ref, language, stamp: await stamp(target) } };
}

async function toggle(tabId: number, url: string) {
  await withDeadline(async (signal) => {
    const [main] = await browser.scripting.executeScript({
      target: { tabId },
      args: [url],
      func: (clicked: string) => {
        if (location.href !== clicked) return false;
        const page: PageTranslation | undefined = Reflect.get(
          globalThis,
          Symbol.for("sidesloth.translate"),
        );
        return !page?.stop();
      },
    });
    if (!main?.documentId || !main.result || signal.aborted) return;
    const target = { tabId, documentIds: [main.documentId] };
    const start = await settings().catch(
      (): Start => ({ destination: null, error: "error_settings_unreadable" }),
    );
    signal.throwIfAborted();
    await browser.scripting.executeScript({ target, files: ["/translate.js"] });
    signal.throwIfAborted();
    await browser.scripting.executeScript({
      target,
      args: [url, start],
      func: (clicked: string, config: Start) => {
        const page: PageTranslation | undefined = Reflect.get(
          globalThis,
          Symbol.for("sidesloth.translate"),
        );
        if (location.href === clicked) page?.start(config);
      },
    });
  });
}

// Serialize menu clicks only until the page has installed its cancel handle.
const clicks = new Map<number, Promise<void>>();
export function toggleTranslation(info: Browser.contextMenus.OnClickData, tab: Browser.tabs.Tab) {
  const id = tab.id;
  const url = info.pageUrl;
  if (id === undefined || !url || info.frameId || tab.url !== url) return;
  if (!site(url)) {
    // Store pages forbid even the script that would display an inline notice.
    void browser.windows
      .create({
        type: "popup",
        url: browser.runtime.getURL("/translation-notice.html"),
        width: 440,
        height: 280,
        incognito: tab.incognito,
      })
      .catch(() =>
        browser.action.setTitle({
          tabId: id,
          title: browser.i18n.getMessage("translate_restricted"),
        }),
      )
      .catch(() => undefined);
    return;
  }
  const pending = (clicks.get(id) ?? Promise.resolve())
    .then(() => toggle(id, url))
    .catch(async () => {
      await browser.action
        .setTitle({ tabId: id, title: browser.i18n.getMessage("needs_grant") })
        .catch(() => undefined);
    })
    .finally(() => {
      if (clicks.get(id) === pending) clicks.delete(id);
    });
  clicks.set(id, pending);
}

const queue = createQueue();
const jobs = new Set<() => void>();
function cancelAll() {
  queue.resize(0);
  for (const cancel of jobs) cancel();
}

/** A slot goes to a document, not a stale array of paragraphs. Pulling from
 * that exact document also checks activeTab and site access at dispatch. */
async function run(
  tabId: number,
  documentId: string,
  ticket: string,
  signal: AbortSignal,
): Promise<Reply | null> {
  const [page] = await withDeadline(
    () =>
      browser.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        args: [ticket],
        func: (id: string) => {
          const page: PageTranslation | undefined = Reflect.get(
            globalThis,
            Symbol.for("sidesloth.translate"),
          );
          return page?.take(id) ?? null;
        },
      }),
    signal,
  );
  if (!page?.result || signal.aborted) return null;
  const { ref, language, stamp: expected, texts } = batch.parse(page.result);
  const target = await pinned(ref);
  if (!target || (await stamp(target)) !== expected) return { error: "translate_unavailable" };
  signal.throwIfAborted();
  const result = await translateBatch(guardedLlm(target), {
    language,
    texts,
    signal,
    contextTokens: contextWindowOf(target.model) ?? undefined,
  });
  if (result.call?.error) return { error: errorMessage[result.call.error.kind] };
  return { texts: result.texts, unchanged: result.unchanged };
}

export function serveTranslation(port: Browser.runtime.Port) {
  const sender = port.sender;
  const tabId = sender?.tab?.id;
  const documentId = sender?.documentId;
  if (
    sender?.id !== browser.runtime.id ||
    sender.frameId !== 0 ||
    tabId === undefined ||
    !documentId ||
    !sender.url ||
    !site(sender.url)
  )
    return port.disconnect();
  const job = new AbortController();
  const { signal } = job;
  const finish = () => {
    if (!jobs.delete(finish)) return;
    job.abort();
    port.disconnect();
  };
  jobs.add(finish);
  port.onDisconnect.addListener(finish);
  const receive = (message: unknown) => {
    port.onMessage.removeListener(receive);
    const ticket = z
      .string()
      .check(z.regex(/^\d{1,10}(-\d{1,10}){3}$/))
      .safeParse(message);
    if (!ticket.success) return finish();
    void acquire(ticket.data).catch(finish);
  };
  const acquire = async (ticket: string) => {
    const options = await loadTranslationSettings();
    if (signal.aborted) return;
    if (!options) {
      port.postMessage({ error: "error_settings_unreadable" } satisfies Reply);
      return finish();
    }
    queue.resize(options.concurrency);
    queue.acquire(signal, () => {
      const ping = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
      const timeout = setTimeout(finish, 90_000);
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(ping);
          clearTimeout(timeout);
        },
        { once: true },
      );
      void run(tabId, documentId, ticket, signal)
        .catch((): Reply => ({ error: "translate_failed" }))
        .then((reply) => {
          if (!signal.aborted) port.postMessage(reply ?? { texts: [], unchanged: [] });
        })
        .finally(finish);
    });
  };
  port.onMessage.addListener(receive);
}

export function registerTranslation() {
  watchTranslationSettings((options) => {
    if (options) queue.resize(options.concurrency);
    else cancelAll();
  });
  browser.permissions.onRemoved.addListener(({ origins }) => {
    if (!origins?.length) return;
    // A wildcard removal may cover both a page and its provider. Fail closed
    // even when the worker was asleep and has no list of reading sessions.
    void browser.storage.session.set({ [EPOCH]: crypto.randomUUID() });
    cancelAll();
    void browser.tabs.query({}).then((tabs) => {
      for (const tab of tabs)
        if (tab.id !== undefined && tab.url && site(tab.url))
          void browser.tabs
            .sendMessage(tab.id, REVOKE_TRANSLATION, { frameId: 0 })
            .catch(() => undefined);
    });
  });
}
