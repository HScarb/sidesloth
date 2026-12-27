import { createActor, useShadowRoots } from "@sidesloth/actions";
import { isTranslationHost } from "@sidesloth/perception/translation";
import { browser } from "wxt/browser";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";

/** Where page-actor.ts finds the actor again; element numbers live as long as the document. */
const KEY = Symbol.for("sidesloth.actor");

// Injected only when a tool looks at a page or acts on it.
export default defineUnlistedScript(() => {
  if (Reflect.get(globalThis, KEY)) return;
  const { dom } = browser as {
    dom?: { openOrClosedShadowRoot(element: Element): ShadowRoot | null };
  };
  if (dom)
    useShadowRoots((element) => {
      if (isTranslationHost(element)) return null;
      try {
        return dom.openOrClosedShadowRoot(element);
      } catch {
        // It takes HTML elements only, not SVG.
        return element.shadowRoot;
      }
    });
  Reflect.set(globalThis, KEY, createActor(document));
});
