import { expect, test } from "vitest";
import snapshots from "../apps/extension/manifest.permissions.json";
import { verifyDist } from "./verify-dist";

const variant = "chrome-mv3";
const base = snapshots[variant];

test("the two production variants cannot trade permissions", () => {
  verifyDist(variant, base, {});
  verifyDist("chrome-mv3-tabs", snapshots["chrome-mv3-tabs"], {});
  expect(() => verifyDist(variant, snapshots["chrome-mv3-tabs"], {})).toThrow(/permissions/);
});

test.each([
  { permissions: [...base.permissions, "history"] },
  { optional_permissions: ["debugger"] },
  { optional_host_permissions: ["<all_urls>"] },
  { host_permissions: ["https://example.test/*"] },
  { content_scripts: [{ matches: ["<all_urls>"], js: ["reader.js"] }] },
  { web_accessible_resources: [] },
])("rejects an unapproved manifest field %j", (change) => {
  expect(() => verifyDist(variant, { ...base, ...change }, {})).toThrow(/manifest/);
});

test.each([
  'eval("unsafe")',
  'new Function ("unsafe")',
  'setTimeout("unsafe", 0)',
  "window.setInterval(`unsafe`, 1)",
  'import("https://example.test/code")',
  'importScripts("https://example.test/sw.js")',
  '<script src="//example.test/code"></script>',
  'script.src = "https://example.test/module"',
  'const endpoint = "https://ai-gateway.vercel.sh/v1"',
])("rejects a new hit in a nested chunk %s", (code) => {
  expect(() => verifyDist(variant, base, { "chunks/nested.js": code })).toThrow(
    /chunks\/nested.js/,
  );
});

test("local imports, function timers and inert links remain valid", () => {
  verifyDist(variant, base, {
    "sidepanel.html": '<a href="https://example.test/">source</a><script src="/panel.js"></script>',
    "panel.js": 'import("./local.js"); setTimeout(() => read(), 0)',
  });
});
