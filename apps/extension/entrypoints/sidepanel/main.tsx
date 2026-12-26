import "../../src/platform/zod-jitless";
import { render } from "@solidjs/web";
import { App } from "../../src/ui/App";
import { setUpPage } from "../../src/ui/page-setup";
import "../../src/ui/styles.css";

// Drafts, recording settings and results exist only in this page.
await setUpPage(
  () =>
    !document.querySelector("textarea")?.value &&
    !document.querySelector(
      '[data-ref], [data-excerpt], [data-file], [data-record-draft], [data-record][aria-expanded="true"], [data-record-live]',
    ),
);
const root = document.getElementById("root");
if (root) render(() => <App />, root);
