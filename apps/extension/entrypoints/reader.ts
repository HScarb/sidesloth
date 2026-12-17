import { readPage } from "@sidesloth/perception";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { benchStall } from "../src/bench-faults";

// Injected on demand by PageAccess.read. The snapshot is the script's result,
// handed back through executeScript; nothing is stored on the page.
export default defineUnlistedScript({
  globalName: false,
  main: () => {
    benchStall(160);
    return readPage(document);
  },
});
