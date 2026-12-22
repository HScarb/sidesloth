// Loaded in <head>, before the first paint, so a chosen theme or text size does
// not flash. It can only read synchronously: src/ui/page-setup.ts keeps this
// localStorage copy equal to the saved preferences and fires "storage" here.
(() => {
  const system = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem("appearance") ?? "{}");
    } catch {
      // Unreadable: the defaults, until the page writes the copy again.
    }
    const isDark = saved.theme === "dark" || (saved.theme !== "light" && system.matches);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    document.documentElement.dataset.textSize = saved.textSize ?? "standard";
  };
  apply();
  system.addEventListener("change", apply);
  addEventListener("storage", apply);
})();
