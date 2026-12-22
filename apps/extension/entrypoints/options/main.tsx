import "../../src/platform/zod-jitless";
import { render } from "@solidjs/web";
import { OptionsApp } from "../../src/options/OptionsApp";
import { setUpPage } from "../../src/ui/page-setup";
import "../../src/ui/styles.css";
import "../../src/options/options.css";

await setUpPage();
const root = document.getElementById("root");
if (root) render(() => <OptionsApp />, root);
