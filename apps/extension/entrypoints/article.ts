import { readPage } from "@sidesloth/perception";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";

// Unlike question answering, an export must leave collapsed text for explicit expansion.
export default defineUnlistedScript({
  globalName: false,
  main: () => readPage(document, { article: true }),
});
