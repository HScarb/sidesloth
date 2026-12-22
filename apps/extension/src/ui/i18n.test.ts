import { afterEach, expect, test } from "vitest";
import english from "../../public/_locales/en/messages.json";
import chinese from "../../public/_locales/zh_CN/messages.json";
import { language, msg, setMessages } from "./i18n";

afterEach(() => setMessages(null));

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

test("a chosen language replaces the browser's, with its placeholders filled in as given", () => {
  setMessages({ language: "zh-CN", entries: chinese });
  expect(language()).toBe("zh-CN");
  expect(msg("video_copy")).toBe(chinese.video_copy.message);
  expect(msg("video_saved", "a $1 $& model")).toBe(
    chinese.video_saved.message.replace("$MODEL$", () => "a $1 $& model"),
  );
});
