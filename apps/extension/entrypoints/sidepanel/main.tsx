import "../../src/platform/zod-jitless";
import { render } from "@solidjs/web";
import { App } from "../../src/ui/App";
import { language, msg } from "../../src/ui/i18n";
import "../../src/ui/styles.css";

document.documentElement.lang = language();
document.title = msg("app_name");
const root = document.getElementById("root");
if (root) render(() => <App />, root);
