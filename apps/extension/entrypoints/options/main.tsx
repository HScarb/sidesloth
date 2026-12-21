import "../../src/platform/zod-jitless";
import { render } from "@solidjs/web";
import { OptionsApp } from "../../src/options/OptionsApp";
import { language, msg } from "../../src/ui/i18n";
import "../../src/ui/styles.css";
import "../../src/options/options.css";

document.documentElement.lang = language();
document.title = msg("app_name");
const root = document.getElementById("root");
if (root) render(() => <OptionsApp />, root);
