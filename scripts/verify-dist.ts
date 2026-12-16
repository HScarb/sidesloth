import snapshots from "../apps/extension/manifest.permissions.json" with { type: "json" };

const permissions = [
  "permissions",
  "optional_permissions",
  "host_permissions",
  "optional_host_permissions",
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
  variant: keyof typeof snapshots,
  manifest: Record<string, unknown>,
  files: Record<string, string>,
) {
  const expected: Record<string, string[]> = snapshots[variant];
  for (const field of ["content_scripts", "host_permissions", "web_accessible_resources"]) {
    if (Object.hasOwn(manifest, field))
      throw new Error(`${variant}/manifest.json forbids ${field}`);
  }
  for (const field of permissions) {
    const value = manifest[field];
    if (
      (Array.isArray(value) && value.includes("debugger")) ||
      JSON.stringify(value) !== JSON.stringify(expected[field])
    ) {
      throw new Error(`${variant}/manifest.json unexpected ${field}: ${JSON.stringify(value)}`);
    }
  }
  for (const [path, source] of Object.entries(files)) {
    for (const rule of prohibited) {
      const match = rule.exec(source);
      if (match) throw new Error(`${variant}/${path} at offset ${match.index}: ${match[0]}`);
    }
  }
}
