import { expect, test } from "vitest";
import english from "../../public/_locales/en/messages.json";
import chinese from "../../public/_locales/zh_CN/messages.json";

test("both locales provide the same nonempty labels, including the input", () => {
  expect(Object.keys(chinese).sort()).toEqual(Object.keys(english).sort());
  for (const messages of [english, chinese]) {
    expect(messages).toHaveProperty("question_label");
    for (const entry of Object.values(messages)) {
      expect(entry.message.trim()).not.toBe("");
      const slots = Array.from(entry.message.matchAll(/\$([A-Z_]+)\$/g), (match) =>
        match[1]?.toLowerCase(),
      );
      const vars = "placeholders" in entry ? entry.placeholders : {};
      expect(Object.keys(vars).sort()).toEqual(slots.sort());
    }
  }
});
