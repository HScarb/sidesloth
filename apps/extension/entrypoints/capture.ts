import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { listenForCapture } from "../src/platform/capture-handler";

export default defineUnlistedScript(listenForCapture);
