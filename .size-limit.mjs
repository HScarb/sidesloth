import { globSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { parseAst } from "vite";
import budgets from "./.size-limit.json" with { type: "json" };

function panelScripts(root, html) {
  const initial = new Set();
  function visit(from, specifier) {
    const path = specifier.startsWith("/")
      ? posix.join(root, specifier)
      : posix.join(posix.dirname(from), specifier);
    if (!path.startsWith(`${root}/`)) throw new Error(`Unexpected script path ${path}`);
    if (initial.has(path)) return;
    initial.add(path);
    // Static imports and re-exports only; dynamic import() chunks are lazy.
    for (const entry of parseAst(readFileSync(path, "utf8")).body) {
      if (
        entry.type === "ImportDeclaration" ||
        entry.type === "ExportNamedDeclaration" ||
        entry.type === "ExportAllDeclaration"
      ) {
        if (entry.source) visit(path, entry.source.value);
      }
    }
  }
  const source = readFileSync(html, "utf8");
  for (const [, path] of source.matchAll(
    /<(?:script|link)\b[^>]*\b(?:src|href)=["']([^"']+\.js)["']/gi,
  )) {
    visit(html, path);
  }
  if (!initial.size) throw new Error(`Missing panel scripts in ${html}`);
  return initial;
}

const root = "apps/extension/.output/chrome-mv3";
const initial = panelScripts(root, `${root}/sidepanel.html`);
const checks = budgets.map((budget) => ({
  ...budget,
  path: budget.name === "sidepanel" ? [...initial] : `${root}/${budget.path}`,
}));
for (const chunk of globSync(`${root}/chunks/**/*.js`)) {
  const path = chunk.replaceAll("\\", "/");
  if (!initial.has(path)) checks.push({ name: `lazy ${path}`, path, gzip: true });
}

export default checks;
