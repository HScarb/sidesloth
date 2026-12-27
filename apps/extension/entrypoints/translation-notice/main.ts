import "../../src/ui/styles.css";
import { msg } from "../../src/ui/i18n";
import { setUpPage } from "../../src/ui/page-setup";

await setUpPage();
const heading = document.createElement("h1");
heading.classList.add("text-base", "font-semibold");
heading.textContent = msg("translate_restricted");
const hint = document.createElement("p");
hint.classList.add("leading-relaxed", "text-muted");
hint.textContent = msg("translate_restricted_hint");
const close = document.createElement("button");
close.classList.add("btn-primary", "mt-auto", "self-end");
close.textContent = msg("options_close");
close.addEventListener("click", () => window.close());
document.querySelector("main")?.append(heading, hint, close);
close.focus();
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.close();
});
