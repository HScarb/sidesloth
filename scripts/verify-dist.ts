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
export type KnownHit = { file: string; match: string; source: string };

export const knownHits: readonly KnownHit[] = [
  {
    file: "reader.js",
    match: ".src=`https://",
    source:
      "defuddle 0.19.13 rewrites lite-youtube placeholders into an embed iframe inside its detached clone, which loads nothing; the reader never reads iframes",
  },
];

const prohibited = [
  /\beval\s*\(/,
  /\b(?:new\s+)?Function\s*\(/,
  /\bset(?:Timeout|Interval)\s*\(\s*["'`]/,
  /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i,
  /(?:\b(?:importScripts|import|Worker|SharedWorker)\s*\(|\b(?:import|from)\s*|\.src\s*=|@import\s*|url\()\s*["'`]?(?:https?:)?\/\//i,
  /(?:https?:)?\/\/[^\s"'`]+\.m?js\b/i,
  /\b(?:ai-)?gateway\.vercel\.(?:sh|com|ai|app)\b/i,
];

export function verifyDist(
  manifest: Record<string, unknown>,
  files: Record<string, string>,
  allowed: readonly KnownHit[] = [],
) {
  const expected: Record<string, string[]> = snapshot;
  for (const field of ["content_scripts", "host_permissions", "web_accessible_resources"]) {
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
    for (const rule of prohibited) {
      for (const match of source.matchAll(new RegExp(rule, `${rule.flags}g`))) {
        const known = allowed.find((hit) => hit.file === path && hit.match === match[0]);
        if (!known) throw new Error(`${path} at offset ${match.index}: ${match[0]}`);
        used.add(known);
      }
    }
  }
  const stale = allowed.filter((hit) => !used.has(hit));
  if (stale.length) throw new Error(`known hits no longer found: ${JSON.stringify(stale)}`);
}
