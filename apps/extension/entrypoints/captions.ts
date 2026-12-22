import { readCaptions } from "@sidesloth/adapters/read";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";

// Injected on demand into a video page's own world; the captions are its result.
export default defineUnlistedScript({ globalName: false, main: readCaptions });
