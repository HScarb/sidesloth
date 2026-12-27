// Cases adapted from magpie's internal/catalog tests (MIT, Copyright (c) 2026 yetone).
// See THIRD_PARTY_NOTICES.md. Test the bundled index, not the maintainer's source checkout.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createModelCatalog } from "./model-catalog";

const file = new URL("../../../apps/extension/public/model-catalog.json", import.meta.url);
const lookup = createModelCatalog(JSON.parse(readFileSync(file, "utf8")));
const relay = "https://relay.example/v1";
const official = "https://api.deepseek.com/anthropic";
const go = "https://opencode.ai/inference/go/openai/v1";
const flash = ["low", "high", "max"];

describe("offline model facts", () => {
  test.each([
    "deepseek-flash",
    "deepseek-v4.1-flash-1214",
    "volcengine/deepseek-v4.1-flash-1214",
    "volcengine/DeepSeek-V4-1-Flash-261017",
    "relay/claude-deepseek-v4.1-flash",
    "[WB] DeepSeek V4.1 Flash",
    "DeepSeek_V4p1_Flash (WB)",
    "deepseek-v4.1-flash:free",
    "deepseek-v4.1-flash(high)",
  ])("recognizes %s without borrowing a verified host's off setting", (id) => {
    expect(lookup(id, relay)).toMatchObject({
      maker: "DeepSeek",
      family: "deepseek-flash",
      name: expect.stringContaining("DeepSeek V4.1 Flash"),
      images: true,
      tools: true,
      reasoning: true,
      efforts: flash,
    });
  });

  test("verified toggle is local to a host and family; a slash prefix is not a host", () => {
    for (const id of ["deepseek-flash", "deepseek-v4.1-flash-1214", "deepseek-v4-1-flash-261214"]) {
      expect(lookup(id, official)).toMatchObject({
        toggle: true,
        efforts: ["none", ...flash],
        contextWindow: 1048576,
        maxOutput: 393216,
      });
      expect(lookup(`deepseek/${id}`, "https://api.deepseek.com.example/v1").efforts).toEqual(
        flash,
      );
    }
    expect(lookup("deepseek-v4.1-flash", go).efforts).toEqual(["none", ...flash]);
    expect(lookup("deepseek-v4-pro", go)).toMatchObject({
      images: false,
      efforts: ["high", "max"],
    });
    expect(lookup("deepseek-v4-pro", official)).toMatchObject({
      name: "DeepSeek V4 Pro",
      images: false,
      efforts: ["none", ...flash],
    });
    expect(lookup("deepseek/deepseek-v4-pro", "https://openrouter.ai/api/v1").efforts).toEqual([
      "none",
      "high",
      "xhigh",
    ]);
  });

  test("same hostname, distinct API paths; the provider's row beats aggregate votes", () => {
    const ark = "https://ark.cn-beijing.volces.com/api";
    const id = "deepseek-v4-flash";
    expect(lookup(id, `${ark}/coding/v3`)).toMatchObject({
      toggle: true,
      images: false,
      efforts: [],
    });
    expect(lookup(id, official).images).toBe(true);
    expect(lookup(id, relay).images).toBe(false);
    expect(lookup("deepseek-v4-1-flash-261017", `${ark}/v3`).efforts).toEqual(["none", ...flash]);
    expect(lookup("deepseek-v4.1-flash", `${ark}/coding/v3`).efforts).toEqual(flash);
  });

  test("canonical-only model, gateway rename, smaller input and window annotation", () => {
    expect(lookup("claude-gpt-5.6-cyber", relay)).toMatchObject({
      name: "Daybreak Red",
      contextWindow: 272000,
      maxOutput: 128000,
      images: true,
    });
    expect(lookup("gpt-5", "https://api.openai.com/v1").contextWindow).toBe(272000);
    expect(lookup("claude-deepseek-v4.1-flash[200K]", relay)).toMatchObject({
      name: "DeepSeek V4.1 Flash [200K]",
      contextWindow: 200000,
      efforts: flash,
    });
  });

  test("exact dated snapshots keep their own output cap; only real dates fall back", () => {
    expect(lookup("gpt-4o-2024-05-13", relay).maxOutput).toBe(4096);
    expect(lookup("gpt-4o-2026-09-29", relay).maxOutput).toBe(16384);
    expect(lookup("gpt-4o-2026-02-31", relay)).toEqual({});
    expect(lookup("deepseek-v4.1-flash-0231", relay)).toEqual({});
    const flash1214 = lookup("deepseek-v4.1-flash-1214", relay);
    expect(flash1214.name).toBe("DeepSeek V4.1 Flash 1214");
    expect(flash1214.released).toBeUndefined();
  });

  test("a budget, a switch, and an effort list are distinct", () => {
    expect(
      lookup("gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta"),
    ).toMatchObject({
      budget: true,
      toggle: true,
      reasoning: true,
      efforts: [],
    });
    expect(lookup("mimo-v2.6-flash", relay)).toMatchObject({ reasoning: true, efforts: [] });
    expect(lookup("claude-sonnet-4-6", "https://api.anthropic.com/v1")).toMatchObject({
      images: true,
      pdf: true,
      budget: true,
      efforts: ["low", "medium", "high", "max"],
    });
  });

  test("same-provider family levels and version kin are not a license to copy all features", () => {
    expect(lookup("step-5", go).efforts).toEqual(["low", "medium", "high"]);
    expect(lookup("gpt-6.9-sol", relay)).toEqual({
      reasoning: true,
      efforts: ["low", "medium", "high", "xhigh", "max"],
    });
    expect(lookup("claude-opus-5-high", relay).efforts).toEqual(
      lookup("claude-opus-5", relay).efforts,
    );
  });

  test("text input and reasoning do not imply tool support", () => {
    expect(lookup("openrouter/fusion", "https://openrouter.ai/api/v1")).toMatchObject({
      reasoning: false,
      tools: false,
      images: false,
      efforts: [],
    });
    expect(lookup("fusion", relay)).toMatchObject({ reasoning: true, tools: false });
  });

  test("alternate vendor spellings preserve versions and protected variants", () => {
    expect(lookup("volcengine/kimi-k3-1-pro-261024", relay)).toMatchObject({
      name: "Kimi K3.1 Pro",
      maker: "Moonshot AI",
      contextWindow: 1048576,
    });
    expect(lookup("kimi-k3-1-pro-2610", relay)).toEqual({});
    expect(lookup("kimi-k3-1-pro-mini-261024", relay)).toEqual({});
    expect(lookup("claude-opus-5.5@20260801", relay)).toMatchObject({
      name: "Claude Opus 5.5 20260801",
      maker: "Anthropic",
    });
  });

  test("a router belongs only to its own provider", () => {
    expect(lookup("openrouter/auto", "https://openrouter.ai/api/v1").name).toBe("Auto Router");
    expect(lookup("openrouter/auto", relay)).toEqual({});
  });

  test.each([
    "",
    "__proto__",
    "constructor",
    "auto",
    "free",
    "default",
    "claude-auto",
    "claude-e2e",
    "channel-e2e",
    "deepseek-v4.1-flash[fast]",
    "deepseek-v4.1-flash-pro-max",
    "deepseek-v4-pro-max",
    "gpt-6-sol-mini-private",
    "unknown-text-chat",
    "made-up-foo[1m]",
  ])("does not guess %s", (id) => {
    expect(lookup(id, relay)).toEqual({});
  });

  test("invalid data returns no facts, and a caller cannot corrupt later lookups", () => {
    expect(createModelCatalog(null)("gpt-5", relay)).toEqual({});
    lookup("deepseek-flash", relay).efforts?.pop();
    expect(lookup("deepseek-flash", relay).efforts).toEqual(flash);
  });
});
