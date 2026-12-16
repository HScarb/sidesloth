import { globSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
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
    const module = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
    for (const entry of module.statements) {
      if (ts.isImportDeclaration(entry) || ts.isExportDeclaration(entry)) {
        if (entry.moduleSpecifier) visit(path, entry.moduleSpecifier.text);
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

export default ["chrome-mv3", "chrome-mv3-tabs"].flatMap((variant) => {
  const root = `apps/extension/.output/${variant}`;
  const initial = panelScripts(root, `${root}/sidepanel.html`);
  const checks = budgets.map((budget) => ({
    ...budget,
    name: `${variant} ${budget.name}`,
    path: budget.name === "sidepanel" ? [...initial] : `${root}/${budget.path}`,
  }));
  for (const chunk of globSync(`${root}/chunks/**/*.js`)) {
    const path = chunk.replaceAll("\\", "/");
    if (!initial.has(path)) checks.push({ name: `${variant} lazy ${path}`, path, gzip: true });
  }
  return checks;
});
