import {
  markTranslationHost,
  observeTranslation,
  type TranslationUnit,
} from "@sidesloth/perception/translation";
import { type Browser, browser } from "wxt/browser";
import { type MessageKey, msg } from "../ui/i18n";
import {
  BATCH_CHARS,
  BATCH_SIZE,
  type Batch,
  type Destination,
  MAX_PASSAGE,
  type PageTranslation,
  REVOKE_TRANSLATION,
  type Reply,
  TRANSLATION_PORT,
} from "./protocol";

// A small, document-local cache of templates. The code behind {{0}} stays
// with the original node, never in a request or a saved conversation.
class Recent {
  private readonly rows = new Map<string, string>();
  private size = 0;
  get(source: string) {
    const value = this.rows.get(source);
    if (value) {
      this.rows.delete(source);
      this.rows.set(source, value);
    }
    return value;
  }
  add(source: string, value: string) {
    if (this.rows.has(source)) return;
    this.size += source.length + value.length;
    this.rows.set(source, value);
    for (const [key, entry] of this.rows) {
      if (this.rows.size <= 256 && this.size <= 65536) break;
      this.rows.delete(key);
      this.size -= key.length + entry.length;
    }
  }
}

function route() {
  const { pathname, search, hash } = location;
  const path = pathname + search;
  if (!hash) return path;
  // A fragment can be another message in a webmail app, not a heading.
  // Keep translating only when it actually names a local scroll target.
  try {
    const id = decodeURIComponent(hash.slice(1));
    if (
      document.getElementById(id) ||
      [...document.getElementsByName(id)].some((el) => el.localName === "a")
    )
      return path;
  } catch {
    // A malformed fragment is not a known anchor.
  }
  return path + hash;
}

async function sameLanguage(text: string, language: string) {
  try {
    const detected = await browser.i18n.detectLanguage(text);
    const top = detected.languages[0];
    if (!top || !detected.isReliable || top.percentage < 95) return false;
    const lang = language.toLowerCase();
    const source = top.language.toLowerCase();
    return lang.startsWith("zh") ? lang === source : lang.split("-")[0] === source.split("-")[0];
  } catch {
    return false;
  }
}

function notice() {
  let host: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    host?.remove();
    host = undefined;
  }
  function show(key: MessageKey) {
    clear();
    host = document.createElement("div");
    markTranslationHost(host);
    host.dataset.translationNotice = "";
    const label = document.createElement("span");
    label.setAttribute("role", "status");
    label.textContent = msg(key);
    const style = document.createElement("style");
    style.textContent =
      ":host{all:initial;position:fixed;inset:auto 16px 16px auto;max-width:min(26rem,85vw);z-index:2147483647;pointer-events:none;color-scheme:light dark}span{display:block;background:Canvas;color:CanvasText;border:1px solid GrayText;padding:8px 14px;border-radius:8px;font:14px/1.5 system-ui,sans-serif}";
    host.attachShadow({ mode: "closed" }).append(style, label);
    document.documentElement.append(host);
    timer = setTimeout(clear, 4500);
  }
  return { clear, show };
}

type Pending = { ticket: string; port: Browser.runtime.Port; texts?: string[] };

/** At most one unclaimed slot per page. A grant pulls the latest visible
 * paragraphs, then the next page can join the queue while the model works. */
function read(
  destination: Destination,
  cache: Recent,
  note: ReturnType<typeof notice>,
  stop: () => void,
) {
  const start = route();
  const body = document.body;
  const life = new AbortController();
  const { signal } = life;
  const active = new Set<Pending>();
  const sent = new Set<string>();
  const skipped = new WeakSet<TranslationUnit>();
  const ready = new WeakSet<TranslationUnit>();
  const checked = new WeakSet<TranslationUnit>();
  let waiting: Pending | undefined;
  let frame = 0;
  let count = 0;
  let chars = 0;
  let failures = 0;
  let shown = false;
  let halted = false;
  const page = observeTranslation(document, refresh);
  const hint = setTimeout(() => {
    if (!shown && !halted) note.show(count ? "translate_wait" : "translate_empty");
  }, 1500);

  function cancel() {
    halted = true;
    clearTimeout(hint);
    cancelAnimationFrame(frame);
    for (const request of active) request.port.disconnect();
    active.clear();
    waiting = undefined;
  }
  function fail(key: MessageKey) {
    cancel();
    if (!shown) stop();
    note.show(key);
  }
  function changed() {
    if (route() !== start || body !== document.body) stop();
    return signal.aborted;
  }
  function refresh() {
    if (!halted && !frame) frame = requestAnimationFrame(schedule);
  }
  function display(unit: TranslationUnit, value: string) {
    if (!shown) note.clear();
    shown = true;
    unit.show(value);
  }
  function schedule() {
    frame = 0;
    if (changed() || halted || document.hidden) return;
    let needsSlot = false;
    let checking = 0;
    for (const unit of page.visible()) {
      if (skipped.has(unit)) continue;
      const value = cache.get(unit.text);
      if (value) {
        display(unit, value);
        continue;
      }
      if (sent.has(unit.text)) continue;
      if (unit.text.length > MAX_PASSAGE) {
        skipped.add(unit);
        note.show("translate_skipped");
        continue;
      }
      if (ready.has(unit)) {
        needsSlot = true;
        continue;
      }
      if (checked.has(unit) || checking >= 12) continue;
      checked.add(unit);
      checking++;
      void sameLanguage(unit.text, destination.language).then((same) => {
        (same ? skipped : ready).add(unit);
        refresh();
      });
    }
    if (!needsSlot || waiting) return;
    if (count >= 100 || chars >= 100_000) {
      if (!active.size) fail("translate_limit");
      return;
    }
    try {
      const port = browser.runtime.connect({ name: TRANSLATION_PORT });
      // randomUUID is unavailable in an ordinary HTTP document.
      const request: Pending = {
        port,
        ticket: crypto.getRandomValues(new Uint32Array(4)).join("-"),
      };
      waiting = request;
      active.add(request);
      port.onDisconnect.addListener(() => {
        if (active.has(request)) fail("translate_failed");
      });
      port.onMessage.addListener((reply: Reply) => {
        if (!active.delete(request) || changed()) return;
        if (waiting === request) waiting = undefined;
        if ("error" in reply) return fail(reply.error);
        const texts = request.texts ?? [];
        if (texts.length) {
          const values = new Map<string, string>();
          texts.forEach((text, index) => {
            sent.delete(text);
            const value = reply.texts[index];
            if (value) {
              cache.add(text, value);
              values.set(text, value);
            }
          });
          for (const unit of page.visible()) {
            const value = values.get(unit.text);
            if (value) display(unit, value);
            else if (texts.includes(unit.text)) skipped.add(unit);
          }
          failures = values.size ? 0 : failures + 1;
          if (failures >= 2) return fail("translate_failed");
          if (values.size < texts.length) note.show("translate_skipped");
        }
        refresh();
      });
      port.postMessage(request.ticket);
    } catch {
      fail("translate_failed");
    }
  }

  function take(ticket: string): Batch | null {
    const request = waiting;
    if (!request || request.ticket !== ticket || changed() || halted) return null;
    waiting = undefined;
    if (document.hidden) return null;
    const texts: string[] = [];
    let size = 0;
    for (const unit of page.visible()) {
      const text = unit.text;
      if (
        !ready.has(unit) ||
        skipped.has(unit) ||
        sent.has(text) ||
        cache.get(text) ||
        !unit.current()
      )
        continue;
      if (texts.length && size + text.length > BATCH_CHARS) break;
      if (chars + text.length > 100_000) {
        chars = 100_000;
        break;
      }
      sent.add(text);
      texts.push(text);
      size += text.length;
      chars += text.length;
      if (texts.length >= BATCH_SIZE) break;
    }
    if (!texts.length) return null;
    count++;
    request.texts = texts;
    refresh();
    return { ...destination, texts };
  }
  const revoke = (message: unknown, sender: Browser.runtime.MessageSender) => {
    if (message === REVOKE_TRANSLATION && sender.id === browser.runtime.id) stop();
  };
  browser.runtime.onMessage.addListener(revoke);
  const replaced = new MutationObserver(changed);
  replaced.observe(document.documentElement, { childList: true });
  navigation.addEventListener("currententrychange", changed, { signal });
  window.addEventListener("pagehide", stop, { signal });
  document.addEventListener("visibilitychange", refresh, { signal });
  return {
    take,
    close() {
      life.abort();
      cancel();
      replaced.disconnect();
      page.dispose();
      browser.runtime.onMessage.removeListener(revoke);
      note.clear();
    },
  };
}

export function createPageTranslation(): PageTranslation {
  const note = notice();
  let current: ReturnType<typeof read> | undefined;
  let recent: Recent | undefined;
  let identity = "";
  function stop() {
    note.clear();
    if (!current) return false;
    current.close();
    current = undefined;
    if (browser.extension.inIncognitoContext) recent = undefined;
    return true;
  }
  return {
    stop,
    take: (ticket) => current?.take(ticket) ?? null,
    start({ destination, error }) {
      note.clear();
      if (!destination) return note.show(error ?? "translate_failed");
      if (current) return;
      const key = JSON.stringify([destination.stamp, destination.language, route()]);
      if (key !== identity || !recent) recent = new Recent();
      identity = key;
      current = read(destination, recent, note, () => {
        stop();
        recent = undefined;
      });
    },
  };
}
