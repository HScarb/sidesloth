import { expect, test } from "vitest";
import { repairInput, TOOLS } from "./table";

const mended = (name: keyof typeof TOOLS, input: unknown) => {
  const text = repairInput(name, JSON.stringify(input));
  return TOOLS[name].safeParse(JSON.parse(text ?? "null"));
};

test("the spelling small models use is mended", () => {
  expect(mended("act", { steps: '[{"do":"click","ref":"[a12]"}]' }).data).toEqual({
    steps: [{ do: "click", ref: "a12" }],
  });
  expect(mended("act", { steps: { do: "fill", ref: "a1", value: true } }).data).toEqual({
    steps: [{ do: "fill", ref: "a1", value: "true" }],
  });
  expect(mended("read_tab", { tabId: "12", part: null }).data).toEqual({ tabId: 12 });
  expect(mended("open_page", { to: "[b7]" }).data).toEqual({ to: "b7" });
});

test("what the model meant is never guessed", () => {
  expect(mended("act", { steps: [{ do: "tap", ref: "a1" }] }).success).toBe(false);
  expect(mended("read_tab", { tabId: "[1]" }).success).toBe(false);
  expect(mended("act", { steps: [{ do: "click", ref: "the button" }] }).success).toBe(false);
  expect(repairInput("act", "not json")).toBeNull();
  expect(repairInput("unknown", "{}")).toBeNull();
});
