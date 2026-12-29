import * as perception from "@sidesloth/perception/translation";
import { expect, onTestFinished, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createPageTranslation } from "./page";
import type { Reply } from "./protocol";

const destination = { ref: { provider: "test", model: "test" }, language: "zh-CN", stamp: "a" };
const unit = (text: string, allowUnchanged: boolean) => ({
  text,
  allowUnchanged,
  current: () => true,
  show: vi.fn(),
});

function reader() {
  const page = createPageTranslation();
  onTestFinished(() => {
    page.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    fakeBrowser.reset();
  });
  vi.useFakeTimers();
  vi.stubGlobal("navigation", new EventTarget());
  const notices = vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key) => key);
  vi.spyOn(fakeBrowser.i18n, "detectLanguage").mockImplementation(async () => ({
    isReliable: false,
    languages: [],
  }));
  let visible: perception.TranslationUnit[] = [];
  let refresh = () => {};
  const observe = vi.spyOn(perception, "observeTranslation").mockImplementation((_, change) => {
    refresh = change;
    return { visible: () => visible, dispose: vi.fn() };
  });
  const requests: { ticket: string; reply: (reply: Reply) => void }[] = [];
  vi.spyOn(fakeBrowser.runtime, "connect").mockImplementation(() => {
    let reply = (_: Reply) => {};
    return {
      onDisconnect: { addListener: vi.fn() },
      onMessage: {
        addListener: (fn: typeof reply) => {
          reply = fn;
        },
      },
      disconnect: vi.fn(),
      postMessage: (ticket: string) => requests.push({ ticket, reply }),
    } as unknown as ReturnType<typeof fakeBrowser.runtime.connect>;
  });
  page.start({ destination });
  return {
    requests,
    notices,
    observe,
    page,
    async view(...units: perception.TranslationUnit[]) {
      visible = units;
      refresh();
      await vi.advanceTimersByTimeAsync(48);
    },
    take(...texts: string[]) {
      const request = requests.shift();
      if (!request) throw new Error("No translation requested");
      expect(page.take(request.ticket)).toEqual({ ...destination, texts });
      return request.reply;
    },
  };
}

test("two batches of names still count after scrolling away, without hosts or waiting notices", async () => {
  const r = reader();
  for (const name of ["GPT", "MMLU"]) {
    const title = unit(name, true);
    await r.view(title);
    const reply = r.take(name);
    await r.view();
    reply({ texts: [null], unchanged: [0] });
    expect(title.show).not.toHaveBeenCalled();
  }
  await vi.advanceTimersByTimeAsync(1600);
  expect(r.notices).not.toHaveBeenCalled();
  const body = unit("A new evaluation", false);
  await r.view(body);
  r.take(body.text)({ texts: ["新评测"], unchanged: [] });
  expect(body.show).toHaveBeenCalledWith("新评测");
  expect(r.observe).toHaveBeenCalledWith(document, expect.any(Function), destination.language);
});

test("identical prose and title share a request, not a skip or an unchanged cache hit", async () => {
  const r = reader();
  const title = unit("Atlas", true);
  const prose = unit("Atlas", false);
  await r.view(prose, title);
  r.take("Atlas")({ texts: [null], unchanged: [0] });
  expect(r.notices).toHaveBeenCalledWith("translate_skipped", []);
  await r.view(prose, title, unit("Atlas", true));
  expect(r.requests).toHaveLength(0);
  expect(title.show).not.toHaveBeenCalled();
  expect(prose.show).not.toHaveBeenCalled();
  prose.allowUnchanged = true;
  await r.view(prose);
  expect(r.requests).toHaveLength(0);
  title.allowUnchanged = false;
  await r.view(title);
  r.take("Atlas")({ texts: ["图集"], unchanged: [] });
  expect(title.show).toHaveBeenCalledWith("图集");
  const next = unit("Atlas", true);
  await r.view(next);
  expect(next.show).toHaveBeenCalledWith("图集");
  expect(r.requests).toHaveLength(0);
});

test("a late name clears the waiting hint and a cached name never blocks prose at dispatch", async () => {
  const r = reader();
  const title = unit("MMLU", true);
  await r.view(title);
  const reply = r.take(title.text);
  await vi.advanceTimersByTimeAsync(1600);
  expect(r.notices).toHaveBeenCalledWith("translate_wait", []);
  reply({ texts: [null], unchanged: [0] });
  expect(document.querySelector("[data-translation-notice]")).toBeNull();
  expect(title.show).not.toHaveBeenCalled();
  r.page.stop();
  r.page.start({ destination });
  await r.view(unit("MMLU", true));
  await vi.advanceTimersByTimeAsync(1600);
  expect(r.requests).toHaveLength(0);
  expect(document.querySelector("[data-translation-notice]")).toBeNull();
  const prose = unit("MMLU", false);
  await r.view(prose);
  prose.allowUnchanged = true;
  const grant = r.requests.shift();
  if (!grant) throw new Error("No translation requested for prose");
  expect(r.page.take(grant.ticket)).toBeNull();
  grant.reply({ texts: [], unchanged: [] });
  prose.allowUnchanged = false;
  await r.view(prose);
  r.take("MMLU")({ texts: ["多任务语言理解"], unchanged: [] });
  expect(prose.show).toHaveBeenCalledWith("多任务语言理解");
});

test("a late name reply from a stopped session cannot populate the new session's cache", async () => {
  const r = reader();
  const title = unit("MMLU", true);
  await r.view(title);
  const reply = r.take(title.text);
  r.page.stop();
  r.page.start({ destination });
  reply({ texts: [null], unchanged: [0] });
  await r.view(title);
  r.take(title.text)({ texts: ["多任务语言理解"], unchanged: [] });
  expect(title.show).toHaveBeenCalledWith("多任务语言理解");
});

test("a formerly skipped paragraph can be translated after becoming a title", async () => {
  const r = reader();
  const item = unit("By Skill", false);
  await r.view(item);
  r.take(item.text)({ texts: [null], unchanged: [0] });
  await r.view(item);
  expect(r.requests).toHaveLength(0);
  item.allowUnchanged = true;
  await r.view(item);
  r.take(item.text)({ texts: ["按技能"], unchanged: [] });
  expect(item.show).toHaveBeenCalledWith("按技能");
});

test.each([false, true])(
  "two invalid batches stop dispatch (allowUnchanged: %s)",
  async (allow) => {
    const r = reader();
    await r.view(unit("MMLU", true));
    r.take("MMLU")({ texts: [null], unchanged: [0] });
    const invalid = { texts: [null], unchanged: allow ? [] : [0] };
    await r.view(unit("First", allow));
    const reply = r.take("First");
    await r.view(unit("First", !allow));
    reply(invalid);
    await r.view(unit("Second", allow));
    r.take("Second")(invalid);
    expect(r.notices).toHaveBeenCalledWith("translate_failed", []);
    await r.view(unit("Third", true));
    expect(r.requests).toHaveLength(0);
    expect(r.page.stop()).toBe(false); // No hosts to keep observing after failure.
  },
);
