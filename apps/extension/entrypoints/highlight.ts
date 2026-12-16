import { browser } from "wxt/browser";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import * as schema from "zod/mini";
import { onMessage } from "../src/platform/protocol";

export default defineUnlistedScript(() => {
  const marker = Symbol.for("sidesloth.highlight");
  if (Reflect.has(globalThis, marker)) return;
  onMessage("ping", ({ sender, data }) => {
    if (
      sender.id !== browser.runtime.id ||
      sender.url !== browser.runtime.getURL("/sidepanel.html")
    ) {
      return;
    }
    if (schema.null().safeParse(data).success) return "pong";
  });
  Reflect.set(globalThis, marker, true);
});
