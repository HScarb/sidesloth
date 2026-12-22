import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { listenForSelection } from "../src/platform/selection-handler";

export default defineUnlistedScript(listenForSelection);
