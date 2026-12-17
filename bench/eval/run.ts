// Runs main.ts through Vite's module runner: the workspace packages use
// extensionless imports, which Node's own TypeScript support cannot resolve.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
await runnerImport(join(here, "main.ts"), { configFile: false, logLevel: "error" });
