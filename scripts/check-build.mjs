import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyDist } from "./verify-dist.ts";

for (const variant of ["chrome-mv3", "chrome-mv3-tabs"]) {
  const cwd = join("apps/extension/.output", variant);
  const paths = globSync("**/*.{js,mjs,cjs,html,css,json}", { cwd });
  const files = Object.fromEntries(
    paths.map((path) => [path, readFileSync(join(cwd, path), "utf8")]),
  );
  verifyDist(variant, JSON.parse(files["manifest.json"]), files);
  console.log(`Verified ${variant} permissions and scanned ${paths.length} files`);
}
