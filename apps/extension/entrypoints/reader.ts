import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";

export default defineUnlistedScript({
  globalName: false,
  async main() {
    return document.title;
  },
});
