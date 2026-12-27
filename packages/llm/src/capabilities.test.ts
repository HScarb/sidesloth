import { expect, test } from "vitest";
import { model, provider } from "../test/targets";
import {
  contextWindowOf,
  displayName,
  effortKey,
  effortOptions,
  imageSupport,
  type Model,
  modelChoiceSchema,
  protocolOf,
  providerSettingsSchema,
  reasoningSupport,
  resolveTarget,
  testEndpoint,
  toolSupport,
} from "./settings";

const id = "volcengine/deepseek-v4.1-flash";
const flash: Model = {
  ...model(id),
  known: {
    name: "DeepSeek V4.1 Flash",
    tools: true,
    images: true,
    reasoning: true,
    efforts: ["low", "high", "max"],
    contextWindow: 1000000,
  },
};

test("offline facts enhance a model without overwriting the provider's list or model ID", () => {
  const p = provider({ models: [flash] });
  const selected = { provider: p.id, model: id };
  const key = effortKey(p.id, id);
  const choice = modelChoiceSchema.parse({ selected, effort: { [key]: "max" } });
  const settings = providerSettingsSchema.parse({ version: 2, providers: [p] });
  expect(settings.providers[0]?.models[0]).not.toHaveProperty("known");
  const target = resolveTarget(settings, choice, (_, m) => ({ ...m, known: flash.known }));
  expect(target).toMatchObject({ model: { id }, effort: "max" });
  expect(displayName(flash)).toBe("DeepSeek V4.1 Flash");
  const limited = { ...flash, info: { images: false, reasoning: false, contextWindow: 8192 } };
  expect(imageSupport(limited)).toBe(false);
  expect(contextWindowOf(limited)).toBe(8192);
  expect(effortOptions(limited, p)).toEqual([]);
  const custom = {
    ...limited,
    prefs: { ...limited.prefs, images: "yes", displayName: "Work" },
  } as Model;
  expect(imageSupport(custom)).toBe(true);
  expect(displayName(custom)).toBe("Work");
});

test("only a current, conclusive negative tool probe beats a positive declaration", () => {
  const p = provider({
    models: [flash],
    endpoints: { chat: "https://example.org/v1", responses: "https://example.org/v1" },
  });
  const old = { ok: true, toolCalls: false, protocol: protocolOf(p, flash), testedAt: 1 };
  const status = { ...old, endpoint: testEndpoint(p, "chat") };
  expect(toolSupport(flash, old, p)).toBe(true);
  expect(toolSupport(flash, status, p)).toBe(false);
  expect(toolSupport(flash, status, { ...p, protocol: "responses" })).toBe(true);
  expect(
    toolSupport(flash, status, { ...p, endpoints: { chat: "https://example.org/other" } }),
  ).toBe(true);
  expect(toolSupport({ ...flash, prefs: { ...flash.prefs, tools: "yes" } }, status, p)).toBe(true);
  expect(toolSupport({ ...flash, prefs: { ...flash.prefs, tools: "no" } }, undefined, p)).toBe(
    false,
  );
});

test("a saved effort stays stored but is not sent where unsupported", () => {
  const p = provider({ models: [flash] });
  const key = effortKey(p.id, id);
  const choice = modelChoiceSchema.parse({
    selected: { provider: p.id, model: id },
    effort: { [key]: "medium" },
  });
  expect(resolveTarget({ version: 2, providers: [p] }, choice)?.effort).toBeNull();
  expect(choice.effort[key]).toBe("medium");
  const switchOnly = { ...model("switch"), info: { reasoning: true, toggle: true, efforts: [] } };
  expect(reasoningSupport(switchOnly)).toBe(true);
  expect(effortOptions(switchOnly, p)).toEqual([]);
  expect(
    effortOptions({ ...flash, info: { alwaysThinks: true, efforts: ["none", "high"] } }, p),
  ).toEqual(["high"]);
  expect(
    effortOptions(
      { ...flash, info: { efforts: ["minimal", "low", "max"] } },
      { ...p, protocol: "anthropic" },
    ),
  ).toEqual(["low", "max"]);
  expect(
    effortOptions(
      { ...flash, info: { efforts: ["none", "low", "max"] } },
      { ...p, protocol: "gemini" },
    ),
  ).toEqual(["low"]);
});
