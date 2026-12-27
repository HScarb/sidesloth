import { defaultPrefs, type Model, type Provider, type ProviderSettings } from "@sidesloth/llm";
import { expect, test } from "vitest";
import {
  cleanChoice,
  cleanStatus,
  inGroups,
  mergeListed,
  newProvider,
  normalize,
  saveProblem,
} from "./rules";

const model = (id: string, extra: Partial<Model> = {}): Model => ({
  id,
  enabled: false,
  source: "list",
  listed: true,
  info: {},
  prefs: defaultPrefs(),
  ...extra,
});
const provider = (id: string, models: Model[], extra: Partial<Provider> = {}): Provider => ({
  ...newProvider(id),
  name: id,
  endpoints: { chat: "https://api.test/v1" },
  models,
  ...extra,
});

test("a fresh list adds new models, keeps enabled missing ones unlisted and drops the rest", () => {
  const merged = mergeListed(
    [
      model("kept", { enabled: true }),
      model("unused"),
      model("gone-but-used", { enabled: true }),
      model("by-hand", { source: "manual", listed: false, enabled: true }),
    ],
    [
      { id: "kept", contextWindow: 8000 },
      { id: "fresh", reasoning: true, images: true },
    ],
  );
  expect(merged.added).toEqual(["fresh"]);
  expect(merged.dropped).toBe(2);
  expect(merged.models.map((m) => [m.id, m.enabled, m.listed])).toEqual([
    ["kept", true, true],
    ["gone-but-used", true, false],
    ["by-hand", true, false],
    ["fresh", false, true],
  ]);
  expect(merged.models[0]?.info).toEqual({ contextWindow: 8000 });
  expect(merged.models[3]?.info).toEqual({ reasoning: true, images: true });
});

test("a matching list enriches a manual model without replacing the user's preferences", () => {
  const manual = model("same", {
    source: "manual",
    listed: false,
    enabled: true,
    prefs: { ...defaultPrefs(), images: "no", displayName: "Mine" },
  });
  const info = { contextWindow: 128000, images: true, tools: true };
  const merged = mergeListed([manual], [{ id: "same", ...info }]);
  expect(merged.models).toEqual([{ ...manual, info }]);
  expect(mergeListed(merged.models, []).models).toEqual(merged.models);
  expect(merged.added).toEqual([]);
});

test("saving needs a name and an endpoint, valid header names and extra bodies", () => {
  const ok = provider("p", [model("m")]);
  expect(saveProblem(normalize({ version: 2, providers: [ok] }))).toBeNull();
  expect(saveProblem({ version: 2, providers: [{ ...ok, name: " " }] })?.kind).toBe("name");
  expect(saveProblem({ version: 2, providers: [{ ...ok, endpoints: {} }] })?.kind).toBe("endpoint");
  const header = { ...ok, headers: [{ name: "Bad Name", value: "x" }] };
  expect(saveProblem({ version: 2, providers: [header] })?.kind).toBe("header");
  const extra = { ...ok, models: [model("m", { prefs: { ...defaultPrefs(), extraBody: "[1]" } })] };
  expect(saveProblem({ version: 2, providers: [extra] })).toEqual({
    kind: "extra-body",
    provider: "p",
    model: "m",
  });
});

test("normalizing drops empty header rows and moves the default to a configured protocol", () => {
  const draft: ProviderSettings = {
    version: 2,
    providers: [
      provider("p", [], {
        name: "  Gateway ",
        protocol: "chat",
        endpoints: { anthropic: "https://api.test/v1" },
        headers: [
          { name: "", value: "" },
          { name: " X-Team ", value: "a" },
        ],
      }),
    ],
  };
  const [p] = normalize(draft).providers;
  expect(p?.name).toBe("Gateway");
  expect(p?.protocol).toBe("anthropic");
  expect(p?.headers).toEqual([{ name: "X-Team", value: "a" }]);
});

test("after a save, choices and results of what no longer exists are dropped", () => {
  const settings: ProviderSettings = {
    version: 2,
    providers: [
      provider("p1", [model("vendor/m")], {
        keys: [{ id: "k", label: "", key: "sk-1", enabled: true }],
      }),
    ],
  };
  expect(
    cleanChoice(
      {
        selected: { provider: "p2", model: "x" },
        effort: { "p1/vendor/m": "high", "p2/x": "low" },
      },
      settings,
    ),
  ).toEqual({ selected: null, effort: { "p1/vendor/m": "high" } });
  const ok = { ok: true, testedAt: 1 };
  expect(
    cleanStatus(
      {
        p1: { keys: { k: ok, old: ok }, models: { "vendor/m": ok, removed: ok } },
        p2: { keys: {}, models: { x: ok } },
      },
      settings,
    ),
  ).toEqual({ p1: { keys: { k: ok }, models: { "vendor/m": ok } } });
});

test("groups run at most three at a time and every item runs", async () => {
  let active = 0;
  let peak = 0;
  const done: number[] = [];
  await inGroups([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, n % 3));
    active -= 1;
    done.push(n);
  });
  expect(peak).toBe(3);
  expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
});
