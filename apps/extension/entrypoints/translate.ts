import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { createPageTranslation } from "../src/translation/page";

// Registration only. A later command addressed to this document starts reading.
export default defineUnlistedScript(() => {
  const key = Symbol.for("sidesloth.translate");
  if (!Reflect.has(globalThis, key)) Reflect.set(globalThis, key, createPageTranslation());
});
