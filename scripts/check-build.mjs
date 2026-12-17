import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { knownHits, verifyDist } from "./verify-dist.ts";

const cwd = "apps/extension/.output/chrome-mv3";
const paths = globSync("**/*.{js,mjs,cjs,html,css,json}", { cwd }).map((path) =>
  path.replaceAll("\\", "/"),
);
const files = Object.fromEntries(
  paths.map((path) => [path, readFileSync(join(cwd, path), "utf8")]),
);
verifyDist(JSON.parse(files["manifest.json"]), files, knownHits);
console.log(`Verified chrome-mv3 permissions and scanned ${paths.length} files`);
