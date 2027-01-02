import snapshot from "../apps/extension/manifest.permissions.json" with { type: "json" };

const permissions = [
  "permissions",
  "optional_permissions",
  "host_permissions",
  "optional_host_permissions",
];

/**
 * Known hits in bundled dependencies, each checked by hand. An entry matches
 * one file and the exact matched text; an entry that no longer matches fails
 * the build too, so the list cannot go stale.
 */
export type KnownHit = { file: RegExp; match: string; source: string };

const dependencies: readonly KnownHit[] = [
  {
    file: /^chunks\/schemas-[\w-]+\.js$/,
    match: "Function(",
    source:
      "zod 4.6.7 (a chunk shared by the side panel and the options page) probes whether new Function works before compiling fast object parsers; every entry imports zod-jitless first, so the probe never runs, and the page CSP would block it anyway",
  },
  {
    file: /^chunks\/sdk-[\w-]+\.js$/,
    match: "ai-gateway.vercel.sh",
    source:
      "ai 7.1.5 statically bundles @ai-sdk/gateway with this default base URL; sidesloth always passes a provider instance, and the E2E egress checks assert no request goes there",
  },
  {
    file: /^chunks\/sdk-[\w-]+\.js$/,
    match:
      "https://vercel.com/docs/ai-gateway/capabilities/video-generation#extending-timeouts-for-node.js",
    source:
      "a documentation link inside an @ai-sdk/gateway error message string in the ai 7.1.5 bundle",
  },
];

export const knownHits = [
  ...dependencies,
  ...dependencies.map((hit) => ({ ...hit, file: /^background\.js$/ })),
];

const prohibited = [
  /\beval\s*\(/,
  /\b(?:new\s+)?Function\s*\(/,
  /\bset(?:Timeout|Interval)\s*\(\s*["'`]/,
  /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i,
  /(?:\b(?:importScripts|import|Worker|SharedWorker)\s*\(|\b(?:import|from)\s*|\.src\s*=|@import\s*|url\()\s*["'`]?(?:https?:)?\/\//i,
  /(?:https?:)?\/\/[^\s"'`]+\.m?js\b/i,
  /\b(?:ai-)?gateway\.vercel\.(?:sh|com|ai|app)\b/i,
  /sidesloth-bench-fault/,
];

export function verifyDist(
  manifest: Record<string, unknown>,
  files: Record<string, string>,
  allowed: readonly KnownHit[] = [],
) {
  const expected: Record<string, string[]> = snapshot;
  if (
    Object.hasOwn(files, "manifest.json") &&
    (manifest.devtools_page !== "devtools.html" || !files["devtools.html"])
  )
    throw new Error("manifest.json must register the bundled devtools.html");
  if (Object.hasOwn(files, "manifest.json")) {
    if (manifest.description !== "__MSG_app_description__")
      throw new Error("manifest.json must use the localized description the stores require");
    // The Chrome Web Store rejects a description longer than 132 characters.
    for (const locale of ["en", "zh_CN"]) {
      const messages = JSON.parse(files[`_locales/${locale}/messages.json`] ?? "{}");
      const text: string = messages.app_description?.message ?? "";
      if (!text.trim() || text.length > 132)
        throw new Error(`${locale} description must have 1 to 132 characters: ${text.length}`);
    }
  }
  for (const field of ["content_scripts", "web_accessible_resources"]) {
    if (Object.hasOwn(manifest, field)) throw new Error(`manifest.json forbids ${field}`);
  }
  for (const field of permissions) {
    const value = manifest[field];
    if (
      (Array.isArray(value) && value.includes("debugger")) ||
      JSON.stringify(value) !== JSON.stringify(expected[field])
    ) {
      throw new Error(`manifest.json unexpected ${field}: ${JSON.stringify(value)}`);
    }
  }
  const used = new Set<KnownHit>();
  for (const [path, source] of Object.entries(files)) {
    if (path === "background.js" && /\bimport\s*\(/.test(source)) {
      throw new Error("background.js cannot use dynamic import");
    }
    for (const rule of prohibited) {
      for (const match of source.matchAll(new RegExp(rule, `${rule.flags}g`))) {
        // The offline index maps an already configured host to a catalog id.
        // Permit only this literal key/value, not a URL or executable code.
        if (
          path === "model-catalog.json" &&
          match[0] === "ai-gateway.vercel.sh" &&
          source.startsWith('"ai-gateway.vercel.sh":[["","vercel"]]', match.index - 1)
        )
          continue;
        const known = allowed.find((hit) => hit.file.test(path) && hit.match === match[0]);
        if (!known) throw new Error(`${path} at offset ${match.index}: ${match[0]}`);
        used.add(known);
      }
    }
  }
  const stale = allowed.filter((hit) => !used.has(hit));
  if (stale.length) throw new Error(`known hits no longer found: ${JSON.stringify(stale)}`);
}
