import "../src/platform/zod-jitless";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { listenForHighlight } from "../src/platform/highlight-handler";

export default defineUnlistedScript(listenForHighlight);
