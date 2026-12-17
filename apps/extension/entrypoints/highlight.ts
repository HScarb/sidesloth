import "../src/platform/zod-jitless";
import { clearHighlight, highlight } from "@sidesloth/perception/highlight";
import { anchorSchema } from "@sidesloth/perception/schema";
import { browser } from "wxt/browser";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { HANDLER_KEY, type HighlightHandler } from "../src/platform/highlight-handler";

// Injected on the first citation or outline click. It installs one handler
// object per document in the isolated world (the page's own scripts cannot see
// it); PageAccess.highlight then calls it with executeScript aimed at the exact
// documentId. While a highlight is shown, a port to the side panel stays open,
// and when the panel goes away the highlight is cleared.
export default defineUnlistedScript(() => {
  const key = Symbol.for(HANDLER_KEY);
  if (Reflect.has(globalThis, key)) return;
  let port: ReturnType<typeof browser.runtime.connect> | null = null;
  const clear = () => {
    clearHighlight(document);
    port?.disconnect();
    port = null;
  };
  const handler: HighlightHandler = {
    show(anchor) {
      const parsed = anchorSchema.safeParse(anchor);
      if (!parsed.success) return "invalid";
      const result = highlight(document, parsed.data);
      if (result === "shown" && !port) {
        port = browser.runtime.connect({ name: "sidesloth-highlight" });
        port.onDisconnect.addListener(() => {
          port = null;
          clearHighlight(document);
        });
      }
      return result;
    },
    clear,
  };
  Reflect.set(globalThis, key, handler);
});
