import {
  CHOICE_KEY,
  defaultPrefs,
  detect,
  listModels,
  type Model,
  type ModelChoice,
  type ModelTest,
  PROVIDERS_KEY,
  type Provider,
  type ProviderSettings,
  type ProviderStatus,
  STATUS_KEY,
  testModel,
} from "@sidesloth/llm";
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { PREFERENCES_KEY } from "../platform/preferences";
import { VIDEO_SETTINGS_KEY } from "../video/storage";
import { OptionsApp } from "./OptionsApp";

vi.mock("@sidesloth/llm", async (original) => ({
  ...(await original<typeof import("@sidesloth/llm")>()),
  detect: vi.fn(),
  listModels: vi.fn(),
  testKey: vi.fn(),
  testModel: vi.fn(),
}));
vi.mock("../platform/protocol", async (original) => ({
  ...(await original<typeof import("../platform/protocol")>()),
  sendMessage: vi.fn(async () => ({ ok: true })),
}));

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

const model = (id: string, extra: Partial<Model> = {}): Model => ({
  id,
  enabled: true,
  source: "list",
  listed: true,
  info: {},
  prefs: defaultPrefs(),
  ...extra,
});
const provider = (id: string, name: string, models: Model[]): Provider => ({
  id,
  name,
  enabled: true,
  protocol: "chat",
  endpoints: { chat: `https://${name.toLowerCase()}.test/v1` },
  keys: [{ id: "k1", label: "main", key: "sk-secret-key-1234", enabled: true }],
  headers: [],
  models,
  fetchedAt: 1,
});

async function seed(
  providers: Provider[],
  choice: ModelChoice = { selected: null, effort: {} },
  status: ProviderStatus = {},
) {
  const settings: ProviderSettings = { version: 2, providers };
  await fakeBrowser.storage.local.set({
    [PROVIDERS_KEY]: settings,
    [CHOICE_KEY]: choice,
    [STATUS_KEY]: status,
  });
}
const stored = async <T,>(key: string) => (await fakeBrowser.storage.local.get(key))[key] as T;

let dispose: (() => void) | undefined;
let root: HTMLElement;

beforeEach(() => {
  location.hash = "#/models";
  vi.spyOn(fakeBrowser.i18n, "getUILanguage").mockReturnValue("en-US");
  vi.spyOn(fakeBrowser.i18n, "getMessage").mockImplementation((key, args) =>
    [key, args].flat().join(" ").trim(),
  );
  vi.spyOn(fakeBrowser.permissions, "request").mockImplementation(async () => true);
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation(async () => true);
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  vi.restoreAllMocks();
  vi.mocked(testModel).mockReset();
  vi.mocked(listModels).mockReset();
  vi.mocked(detect).mockReset();
  fakeBrowser.reset();
});

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}
async function mount() {
  dispose = render(() => <OptionsApp />, root);
  await settle();
}
const $ = <T extends Element = HTMLElement>(selector: string) => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
};
const byText = (text: string, selector = "button") => {
  const found = [...root.querySelectorAll<HTMLElement>(selector)].find((el) =>
    el.textContent?.includes(text),
  );
  if (!found) throw new Error(`missing ${selector} with ${text}`);
  return found;
};
async function click(el: HTMLElement) {
  el.click();
  await settle();
}
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}
const savebar = () => root.querySelector("[data-savebar]");

test("edits stay in a draft until saved, and discarding brings the saved values back", async () => {
  await seed([provider(P1, "One", [model("m1")])]);
  await mount();
  expect(savebar()).toBeNull();

  await type($<HTMLInputElement>(".pname"), "Renamed");
  expect(savebar()?.textContent).toContain("options_unsaved_changes");
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.name).toBe("One");

  await click(byText("options_discard"));
  expect(savebar()).toBeNull();
  expect($<HTMLInputElement>(".pname").value).toBe("One");

  await type($<HTMLInputElement>(".pname"), "Renamed");
  await click($("[data-save]"));
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.name).toBe("Renamed");
  expect(savebar()).toBeNull();
});

test("the model in use and reasoning effort apply at once without the save bar", async () => {
  await seed([provider(P1, "One", [model("vendor/a"), model("b")])]);
  await mount();

  const select = $("#model-choice");
  await click(select);
  await click($('[role=option][data-model="vendor/a"]'));
  expect(document.activeElement).toBe(select);
  expect(select.textContent).toContain("One / vendor/a");
  expect((await stored<ModelChoice>(CHOICE_KEY)).selected).toEqual({
    provider: P1,
    model: "vendor/a",
  });

  await click($('[data-model="vendor/a"] [aria-label="options_params_named vendor/a"]'));
  await click(byText("effort_high", "[data-effort] button"));
  expect((await stored<ModelChoice>(CHOICE_KEY)).effort).toEqual({ [`${P1}/vendor/a`]: "high" });
  expect(byText("effort_high", "[data-effort] button").getAttribute("aria-pressed")).toBe("true");
  expect(savebar()).toBeNull();
});

test("page translation saves its own model, language and batch limit without touching the provider draft", async () => {
  const choice = { selected: { provider: P1, model: "a" }, effort: {} };
  await seed(
    [
      provider(P1, "One", [model("a")]),
      provider(P2, "Two", [model("b"), model("off", { enabled: false })]),
    ],
    choice,
  );
  await fakeBrowser.storage.local.set({ [PREFERENCES_KEY]: { answerLanguage: "ja" } });
  await mount();
  await type($<HTMLInputElement>(".pname"), "Draft");
  const picker = $("#translation-model");
  expect(picker.textContent).toContain("options_translation_follow");
  await click(picker);
  expect(root.querySelector('[role=option][data-model="off"]')).toBeNull();
  await click($('[role=option][data-model="b"]'));
  expect(picker.textContent).toContain("Two / b");
  expect(document.activeElement).toBe(picker);
  const summary = $(".translation summary");
  expect(summary.textContent).toContain("日本語");
  await click(summary);
  await click($("#translation-language"));
  await click($('[role=menuitemradio][value="fr"]'));
  const input = $<HTMLInputElement>("#translation-concurrency");
  expect(input.value).toBe("2");
  await type(input, "17");
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
  expect(summary.textContent).toContain("Français");
  expect(summary.textContent).toContain("17");
  expect(await stored("translation-settings")).toEqual({
    model: { provider: P2, model: "b" },
    language: "fr",
    concurrency: 17,
  });
  expect(await stored(CHOICE_KEY)).toEqual(choice);
  expect($<HTMLInputElement>(".pname").value).toBe("Draft");
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.name).toBe("One");
  expect(savebar()).not.toBeNull();
});

test("page translation keeps the saved limit on invalid input, including a valid prefix", async () => {
  await fakeBrowser.storage.local.set({
    "translation-settings": { model: "follow", language: "en", concurrency: 8 },
  });
  await mount();
  await click($(".translation summary"));
  const input = $<HTMLInputElement>("#translation-concurrency");
  await type(input, "3");
  for (const value of ["33", "", "-1", "0", "2.5", "2e1"]) {
    await type(input, value);
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect($(".translation [role=alert]").textContent).toContain("options_translation_invalid");
    expect(await stored("translation-settings")).toMatchObject({ concurrency: 8 });
  }
  await type(input, "32");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settle();
  expect(await stored("translation-settings")).toMatchObject({ concurrency: 32 });
  expect(root.querySelector(".translation [role=alert]")).toBeNull();
  expect(savebar()).toBeNull();
});

test("page translation flags a disabled fixed model until the user explicitly follows the default", async () => {
  await seed([provider(P1, "One", [model("a"), model("b", { enabled: false })])], {
    selected: { provider: P1, model: "a" },
    effort: {},
  });
  const fixed = { provider: P1, model: "b" };
  await fakeBrowser.storage.local.set({
    "translation-settings": { model: fixed, language: "en", concurrency: 1 },
  });
  await mount();
  const picker = $("#translation-model");
  expect(picker.textContent).toContain("options_translation_unavailable");
  expect(await stored("translation-settings")).toMatchObject({ model: fixed });
  await click(picker);
  await click(byText("options_translation_follow", ".picker button"));
  expect(await stored("translation-settings")).toEqual({
    model: "follow",
    language: "en",
    concurrency: 1,
  });
  expect(picker.textContent).toContain("options_translation_follow");
});

test("page translation follows external settings and answer language, but never edits a damaged choice", async () => {
  await fakeBrowser.storage.local.set({
    [PREFERENCES_KEY]: { uiLanguage: "zh-CN", answerLanguage: "question" },
  });
  await mount();
  expect($(".translation summary").textContent).toContain("简体中文");
  await fakeBrowser.storage.local.set({ [PREFERENCES_KEY]: { answerLanguage: "ko" } });
  await settle();
  expect($(".translation summary").textContent).toContain("한국어");
  await fakeBrowser.storage.local.set({
    "translation-settings": { model: null, language: "en", concurrency: 2 },
  });
  await settle();
  expect($(".defaults [role=alert]").textContent).toContain("options_translation_unreadable");
  expect(root.querySelector("#translation-model")).toBeNull();
  expect($("#model-choice")).toBeDefined();
  expect(await stored("translation-settings")).toMatchObject({ model: null });
});

const setup = `#/models/connect/${P2}`;
const passed: ModelTest = { ok: true, ms: 80, protocol: "chat" };

test("a new provider uses the chosen API and optional key; denied tests and saves do not connect", async () => {
  await seed([]);
  location.hash = setup;
  await mount();
  await click($("[data-add-provider]"));
  await type($(".pname"), "Manual");
  await click(radio("anthropic"));
  await type($('[aria-label="options_url"]'), "https://example.test/v1");
  await click(byText("options_add_model"));
  await type($('[aria-label="options_model_id"]'), "demo");
  await click($("[data-add-model]"));
  expect(testModel).not.toHaveBeenCalled();
  vi.mocked(fakeBrowser.permissions.request).mockImplementationOnce(async () => false);
  await click($("[data-connect-test]"));
  expect(testModel).not.toHaveBeenCalled();
  expect($<HTMLButtonElement>("[data-connect-save]").disabled).toBe(true);
  vi.mocked(testModel).mockResolvedValue({ ...passed, protocol: "anthropic" });
  await click($("[data-connect-test]"));
  expect(vi.mocked(testModel).mock.calls[0]?.[0]).toMatchObject({
    protocol: "anthropic",
    provider: { keys: [] },
    model: { id: "demo" },
  });
  vi.mocked(fakeBrowser.permissions.request).mockImplementationOnce(async () => false);
  await click($("[data-connect-save]"));
  expect(location.hash).toBe(setup);
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers).toEqual([]);
  expect((await stored<ModelChoice>(CHOICE_KEY)).selected).toBeNull();
});

test("first connection reuses the open draft, retries only on click and saves the tested model", async () => {
  await seed([provider(P1, "One", [model("m1"), model("m2")])]);
  await mount();
  await type($(".pname"), "My provider");
  location.hash = setup;
  window.dispatchEvent(new Event("hashchange"));
  await settle();
  expect($<HTMLInputElement>(".pname").value).toBe("My provider");
  expect(root.querySelector("[data-save]")).toBeNull();
  const save = () => $<HTMLButtonElement>("[data-connect-save]");
  expect(save().disabled).toBe(true);
  expect($("[data-connect]").textContent).toContain("one.test");
  await click($("#model-choice"));
  await click($('[role=option][data-model="m2"]'));
  expect(testModel).not.toHaveBeenCalled();
  vi.mocked(testModel)
    .mockResolvedValueOnce({
      ok: false,
      error: { kind: "server", status: 503, retryAfterMs: null, message: "no channel" },
    })
    .mockResolvedValueOnce(passed);
  await click($("[data-connect-test]"));
  expect($("[data-connect]").textContent).toContain("503 no channel");
  expect(save().disabled).toBe(true);
  expect((await stored<ModelChoice>(CHOICE_KEY)).selected).toBeNull();
  await click(byText("connect_retry"));
  expect(testModel).toHaveBeenCalledTimes(2);
  expect(vi.mocked(testModel).mock.calls[1]?.[0].model.id).toBe("m2");
  expect(save().disabled).toBe(false);
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.name).toBe("One");
  await click(save());
  expect((await stored<ModelChoice>(CHOICE_KEY)).selected).toEqual({ provider: P1, model: "m2" });
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.name).toBe("My provider");
  expect(location.hash).toBe(`#/models/return/${P2}`);
});

test("setup discards late and stale successes after editing address, key or model and on cancel", async () => {
  await seed([provider(P1, "One", [model("m1"), model("m2")])]);
  location.hash = setup;
  await mount();
  const pending = Promise.withResolvers<ModelTest>();
  vi.mocked(testModel).mockResolvedValue(passed).mockReturnValueOnce(pending.promise);
  const testButton = () => $("[data-connect-test]");
  const disabled = () => $<HTMLButtonElement>("[data-connect-save]").disabled;
  await click(testButton());
  await type($('[aria-label="options_url"]'), "https://two.test/v1");
  pending.resolve(passed);
  await settle();
  expect(disabled()).toBe(true);
  await click(testButton());
  expect(disabled()).toBe(false);
  await click($('.key [role="switch"]'));
  expect(disabled()).toBe(true);
  await click(testButton());
  expect(disabled()).toBe(false);
  await click($("#model-choice"));
  await click($('[role=option][data-model="m2"]'));
  expect(disabled()).toBe(true);
  const late = Promise.withResolvers<ModelTest>();
  vi.mocked(testModel).mockReturnValueOnce(late.promise);
  await click(testButton());
  await click($("[data-connect-cancel]"));
  expect(vi.mocked(testModel).mock.calls.at(-1)?.[1].signal?.aborted).toBe(true);
  late.resolve(passed);
  await settle();
  expect(root.querySelector("[data-connect]")).toBeNull();
  expect((await stored<ModelChoice>(CHOICE_KEY)).selected).toBeNull();
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.endpoints.chat).toBe(
    "https://one.test/v1",
  );
});

test("testing enabled models runs three at a time and every result lands in provider-status", async () => {
  await seed([
    provider(
      P1,
      "One",
      ["a", "b", "c", "d"].map((id) => model(id)),
    ),
  ]);
  const pending: ((result: ModelTest) => void)[] = [];
  vi.mocked(testModel).mockImplementation(
    () => new Promise<ModelTest>((resolve) => pending.push(resolve)),
  );
  await mount();

  const access = Promise.withResolvers<boolean>();
  vi.mocked(fakeBrowser.permissions.request).mockImplementationOnce(() => access.promise);
  $("[data-test-enabled]").click();
  await vi.waitFor(() => expect(root.querySelectorAll(".mres .dot.run")).toHaveLength(4));
  expect(testModel).not.toHaveBeenCalled();
  access.resolve(true);
  await vi.waitFor(() => expect(testModel).toHaveBeenCalledTimes(3));

  pending[0]?.({ ok: true, ms: 120, toolCalls: true, protocol: "chat" });
  await vi.waitFor(() => expect(testModel).toHaveBeenCalledTimes(4));
  pending[1]?.({ ok: true, ms: 80, toolCalls: false, protocol: "chat" });
  pending[2]?.({
    ok: false,
    error: { kind: "server", status: 503, retryAfterMs: null, message: "no channel" },
  });
  pending[3]?.({ ok: true, ms: 50, toolCalls: true, protocol: "chat" });
  await vi.waitFor(() => expect(root.querySelectorAll(".mres.ok, .mres.bad")).toHaveLength(4));

  const status = await stored<ProviderStatus>(STATUS_KEY);
  expect(Object.keys(status[P1]?.models ?? {}).sort()).toEqual(["a", "b", "c", "d"]);
  expect(status[P1]?.models.c).toMatchObject({ ok: false, error: "503 no channel" });
  expect(status[P1]?.models.b).toMatchObject({ ok: true, ms: 80, toolCalls: false });
  expect(root.querySelectorAll(".mres .dot.run")).toHaveLength(0);
  expect($('[data-model="c"] .mres.bad').textContent).toContain("503 no channel");
});

test("fetching again marks new models, keeps missing enabled ones, drops the rest and keeps manual ones", async () => {
  await seed([
    provider(P1, "One", [
      model("kept"),
      model("unused", { enabled: false }),
      model("gone", { enabled: true }),
      model("by-hand", { source: "manual", listed: false }),
    ]),
  ]);
  vi.mocked(listModels).mockResolvedValue({ ok: true, models: [{ id: "kept" }, { id: "fresh" }] });
  await mount();

  await click($("[data-fetch]"));
  expect($("[data-diff]").textContent).toContain("options_diff 1 2");
  await click(byText("options_filter_all", ".seg button"));
  expect($('[data-model="fresh"]').textContent).toContain("options_tag_new");
  expect($('[data-model="gone"]').textContent).toContain("options_tag_gone");
  expect($('[data-model="by-hand"]').textContent).toContain("options_tag_manual");
  expect(root.querySelector('[data-model="unused"]')).toBeNull();

  await click($("[data-save]"));
  const saved = (await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0];
  expect(saved?.models.map((m) => [m.id, m.enabled, m.listed, m.source])).toEqual([
    ["kept", true, true, "list"],
    ["gone", true, false, "list"],
    ["by-hand", true, false, "manual"],
    ["fresh", false, true, "list"],
  ]);
});

test("deleting a provider and saving clears its model-choice and status entries", async () => {
  const ok = { ok: true, ms: 10, testedAt: 1 };
  await seed(
    [provider(P1, "One", [model("m")]), provider(P2, "Two", [model("n")])],
    { selected: { provider: P1, model: "m" }, effort: { [`${P1}/m`]: "low", [`${P2}/n`]: "high" } },
    {
      [P1]: { keys: { k1: ok }, models: { m: ok } },
      [P2]: { keys: {}, models: { n: ok } },
    },
  );
  await mount();

  await click($('[aria-label="options_delete_provider"]'));
  expect($('[role="alertdialog"]').textContent).toContain("options_delete_used");
  await click($("[data-delete-provider]"));
  expect(savebar()).not.toBeNull();
  expect((await stored<ModelChoice>(CHOICE_KEY)).selected).not.toBeNull();

  await click($("[data-save]"));
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers.map((p) => p.id)).toEqual([P2]);
  expect(await stored<ModelChoice>(CHOICE_KEY)).toEqual({
    selected: null,
    effort: { [`${P2}/n`]: "high" },
  });
  expect(await stored<ProviderStatus>(STATUS_KEY)).toEqual({
    [P2]: { keys: {}, models: { n: ok } },
  });
});

test("an extra body that is not a JSON object is flagged and blocks saving", async () => {
  await seed([provider(P1, "One", [model("m")])]);
  await mount();

  await click($('[aria-label="options_params_named m"]'));
  const textarea = $<HTMLTextAreaElement>(".drawer textarea");
  await type(textarea, "[1, 2]");
  expect($("[data-extra-error]").getAttribute("data-extra-error")).toBe("true");
  expect($("[data-extra-error]").textContent).toContain("options_extra_not_object");
  await type(textarea, "{oops");
  expect($("[data-extra-error]").textContent).toContain("options_extra_invalid");

  await click($("[data-save]"));
  expect(savebar()?.textContent).toContain("options_save_bad_extra m");
  expect(
    (await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.models[0]?.prefs.extraBody,
  ).toBe("");

  await type(textarea, '{"top_k": 20}');
  await click($("[data-save]"));
  expect(
    (await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.models[0]?.prefs.extraBody,
  ).toBe('{"top_k": 20}');
});

test("a new provider can be saved once it has a name and an address", async () => {
  await seed([]);
  await mount();

  await click($("[data-add-provider]"));
  expect(savebar()?.textContent).toContain("options_save_needs");
  expect($<HTMLButtonElement>("[data-save]").disabled).toBe(true);

  await type($<HTMLInputElement>(".pname"), "Gateway");
  expect($<HTMLButtonElement>("[data-save]").disabled).toBe(true);

  await type($<HTMLInputElement>('[aria-label="options_url"]'), "https://gateway.test");
  expect($<HTMLButtonElement>("[data-save]").disabled).toBe(false);

  await click($("[data-save]"));
  const saved = (await stored<ProviderSettings>(PROVIDERS_KEY)).providers;
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    name: "Gateway",
    protocol: "chat",
    endpoints: { chat: "https://gateway.test/v1" },
    keys: [],
  });
  expect(fakeBrowser.permissions.request).toHaveBeenCalledWith({
    origins: ["https://gateway.test/*"],
  });
});

const radio = (protocol: string) =>
  $<HTMLInputElement>(`[data-lane="${protocol}"] input[type="radio"]`);

test("API types are selectable before entering an address, without detection or permission", async () => {
  await seed([]);
  await mount();
  await click($("[data-add-provider]"));
  expect(radio("chat").checked).toBe(true);
  expect($('[aria-label="options_probe"]').closest("details")?.open).toBe(false);
  await click(radio("gemini"));
  await type($<HTMLInputElement>(".pname"), "Gateway");
  await type($<HTMLInputElement>('[aria-label="options_url"]'), "https://gateway.test/v1");
  await click(radio("anthropic"));
  expect(radio("anthropic").checked).toBe(true);
  expect(detect).not.toHaveBeenCalled();
  expect(fakeBrowser.permissions.request).not.toHaveBeenCalled();
  await click($("[data-save]"));
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]).toMatchObject({
    protocol: "anthropic",
    endpoints: { gemini: "https://gateway.test/v1beta", anthropic: "https://gateway.test/v1" },
  });
});

test("detection suggests Responses for OpenAI but only selecting changes the draft", async () => {
  const openai = provider(P1, "OpenAI", []);
  openai.endpoints = { chat: "https://api.openai.com/v1" };
  await seed([openai]);
  vi.mocked(detect).mockResolvedValue([
    { protocol: "chat", endpoint: "https://api.openai.com/v1", model: "gpt-5", ms: 300 },
    { protocol: "responses", endpoint: "https://api.openai.com/v1", model: "gpt-5", ms: 280 },
    {
      protocol: "anthropic",
      endpoint: "https://api.openai.com/v1",
      model: null,
      error: { kind: "bad-request", status: 404, retryAfterMs: null, message: "Not Found" },
    },
  ]);
  await mount();
  await click($("[data-detect]"));
  expect($('[data-lane="anthropic"] .res.bad').textContent).toContain("404 Not Found");
  expect($("[data-lanes-foot]").textContent).toContain("options_protocol_responses");
  expect(radio("chat").checked).toBe(true);
  expect(savebar()).toBeNull();
  expect(root.querySelector("[data-adopt]")).toBeNull();
  await click(radio("responses"));
  await click($("[data-save]"));
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]).toMatchObject({
    protocol: "responses",
    endpoints: { chat: "https://api.openai.com/v1", responses: "https://api.openai.com/v1" },
  });
});

test("reselecting the current API uses its successful /v1 retry and keeps model overrides", async () => {
  const p = provider(P1, "One", [model("m", { prefs: { ...defaultPrefs(), protocol: "gemini" } })]);
  p.endpoints = { chat: "https://one.test/gateway", gemini: "https://other.test/custom" };
  await seed([p]);
  const endpoint = "https://one.test/gateway/v1";
  vi.mocked(detect).mockResolvedValue([
    { protocol: "chat", endpoint, model: "m", ms: 20 },
    { protocol: "responses", endpoint, model: "m", ms: 10 },
  ]);
  await mount();
  await click($("[data-detect]"));
  expect(savebar()).toBeNull();
  expect($('[data-lane="chat"]').textContent).toContain("options_detect_retry");
  await click(radio("chat"));
  expect($<HTMLInputElement>('[aria-label="options_url"]').value).toBe(endpoint);
  expect($('[data-lane="chat"]').textContent).not.toContain("options_detect_retry");
  await click($("[data-save]"));
  const saved = (await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0];
  expect(saved?.endpoints).toEqual({ ...p.endpoints, chat: endpoint });
  expect(saved?.models[0]?.prefs.protocol).toBe("gemini");
});

test("a manual API address wins over a late detection and survives switching types", async () => {
  await seed([provider(P1, "One", [model("m")])]);
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof detect>>>();
  vi.mocked(detect).mockReturnValue(pending.promise);
  await mount();
  await click($("[data-detect]"));
  await click($('[data-sec="connection"] summary'));
  const manual = "https://manual.test/route";
  await type(
    $<HTMLInputElement>('[aria-label="options_lane_url options_protocol_responses"]'),
    manual,
  );
  pending.resolve([{ protocol: "responses", endpoint: "https://one.test/v1", model: "m", ms: 50 }]);
  await settle();
  expect(root.querySelector("[data-lanes-foot]")).toBeNull();
  await click(radio("responses"));
  expect($<HTMLInputElement>('[aria-label="options_url"]').value).toBe(manual);
  await click(radio("chat"));
  await click(radio("responses"));
  await click($("[data-save]"));
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.endpoints).toEqual({
    chat: "https://one.test/v1",
    responses: manual,
  });
});

test("switching to a different configured base drops suggestions from the previous one", async () => {
  const p = provider(P1, "One", []);
  p.endpoints.anthropic = "https://two.test/v1";
  await seed([p]);
  vi.mocked(detect).mockResolvedValue([
    { protocol: "responses", endpoint: "https://one.test/v1", model: "m", ms: 10 },
  ]);
  await mount();
  await click($("[data-detect]"));
  await click(radio("anthropic"));
  await click(radio("responses"));
  await click($("[data-save]"));
  expect((await stored<ProviderSettings>(PROVIDERS_KEY)).providers[0]?.endpoints).toEqual({
    ...p.endpoints,
    responses: "https://two.test/v1",
  });
});

test("a change from another tab reloads a clean page and warns over a draft", async () => {
  await seed([provider(P1, "One", [model("m")])]);
  await mount();

  await fakeBrowser.storage.local.set({
    [PROVIDERS_KEY]: { version: 2, providers: [provider(P1, "Elsewhere", [model("m")])] },
  });
  await settle();
  expect($<HTMLInputElement>(".pname").value).toBe("Elsewhere");
  expect(savebar()).toBeNull();

  await type($<HTMLInputElement>(".pname"), "Mine");
  await fakeBrowser.storage.local.set({
    [PROVIDERS_KEY]: { version: 2, providers: [provider(P1, "Third", [model("m")])] },
  });
  await settle();
  expect($<HTMLInputElement>(".pname").value).toBe("Mine");
  expect(savebar()?.textContent).toContain("options_external");
});

test("deleting all conversations asks first and sends the clear command", async () => {
  const { sendMessage } = await import("../platform/protocol");
  location.hash = "#/data";
  await seed([]);
  await mount();

  await click(byText("options_clear_title"));
  expect(sendMessage).not.toHaveBeenCalled();
  await click($("[data-clear-all]"));
  expect(sendMessage).toHaveBeenCalledWith("chat", { type: "clear" });
  expect(root.querySelector(".toast")?.textContent).toContain("options_cleared");
});

test("clearing API recordings asks separately and never sends the conversation command", async () => {
  const { sendMessage } = await import("../platform/protocol");
  vi.mocked(sendMessage).mockClear();
  location.hash = "#/data";
  await seed([]);
  await mount();
  await click(byText("options_recordings_title"));
  expect($("[role=alertdialog]").textContent).toContain("options_recordings_confirm");
  await click(byText("options_cancel"));
  expect(sendMessage).not.toHaveBeenCalled();
  await click(byText("options_recordings_title"));
  await click($("[data-clear-recordings]"));
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith("chat", { type: "clear-recordings" });
  expect($(".toast").textContent).toContain("options_recordings_cleared");
});

test("the video switches apply at once and follow changes made in the box", async () => {
  location.hash = "#/data";
  await seed([]);
  await mount();
  const checked = (name: string) => $(`[data-video-switch=${name}]`).getAttribute("aria-checked");
  const switches = ["auto", "youtube", "bilibili", "x"];
  expect(switches.map(checked)).toEqual(["true", "true", "true", "false"]);
  const x = byText("options_video_x");
  expect($(`#${x.getAttribute("aria-describedby")}`).textContent).toContain("options_video_x_hint");
  await click(x);
  expect(switches.map(checked)).toEqual(["true", "true", "true", "true"]);
  await click($("[data-video-switch=auto]"));
  expect(await stored(VIDEO_SETTINGS_KEY)).toEqual({
    auto: false,
    youtube: true,
    bilibili: true,
    x: true,
  });
  await fakeBrowser.storage.local.set({
    [VIDEO_SETTINGS_KEY]: { auto: false, youtube: false, bilibili: true },
  });
  await settle();
  expect(switches.map(checked)).toEqual(["false", "false", "true", "false"]);
  expect(savebar()).toBeNull();
});

test("preferences are saved as they are changed, the system prompt also when the page is left", async () => {
  location.hash = "#/preferences";
  await seed([]);
  await fakeBrowser.storage.local.set({ [PREFERENCES_KEY]: { systemPrompt: "Be brief." } });
  await mount();
  const prompt = $<HTMLTextAreaElement>("#system-prompt");
  expect(prompt.value).toBe("Be brief.");
  const dark = $("[data-pref=theme] [value=dark]");
  await click(dark);
  expect(dark.getAttribute("aria-pressed")).toBe("true");
  const select = $("#answer-language");
  expect(select.textContent).toContain("prefs_answer_question");
  await click(select);
  const press = async (key: string) => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await settle();
  };
  expect(document.activeElement).toBe($("[role=menuitemradio][value=question]"));
  await press("ArrowDown");
  expect(document.activeElement).toBe($("[role=menuitemradio][value=interface]"));
  await press("Escape");
  expect(document.activeElement).toBe(select);
  await press("ArrowUp");
  prompt.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  await settle();
  expect(select.getAttribute("aria-expanded")).toBe("false");
  await click(select);
  await click($("[role=menuitemradio][value=ja]"));
  expect(select.textContent).toContain("日本語");
  expect(document.activeElement).toBe(select);
  await type(prompt, "Conclusion first.");
  await click($("[data-pref=textSize] [value=large]"));
  expect(prompt.value).toBe("Conclusion first.");
  dispose?.();
  dispose = undefined;
  await settle();
  expect(await stored(PREFERENCES_KEY)).toEqual({
    uiLanguage: "browser",
    theme: "dark",
    textSize: "large",
    answerLanguage: "ja",
    systemPrompt: "Conclusion first.",
  });
});
