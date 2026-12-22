import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { watchVideos } from "../src/video/watch";

// Registered by the background for YouTube and Bilibili video pages only.
export default defineUnlistedScript(watchVideos);
