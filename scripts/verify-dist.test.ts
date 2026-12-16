import { expect, test } from "vitest";
import base from "../apps/extension/manifest.permissions.json";
import { verifyDist } from "./verify-dist";

test("the build keeps exactly the approved permissions, including tabs", () => {
  verifyDist(base, {});
  const withoutTabs = base.permissions.filter((permission) => permission !== "tabs");
  expect(() => verifyDist({ ...base, permissions: withoutTabs }, {})).toThrow(/permissions/);
});

test.each([
  { permissions: [...base.permissions, "history"] },
  { optional_permissions: ["debugger"] },
  { optional_host_permissions: ["<all_urls>"] },
  { host_permissions: ["https://example.test/*"] },
  { content_scripts: [{ matches: ["<all_urls>"], js: ["reader.js"] }] },
  { web_accessible_resources: [] },
])("rejects an unapproved manifest field %j", (change) => {
  expect(() => verifyDist({ ...base, ...change }, {})).toThrow(/manifest/);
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
  expect(() => verifyDist(base, { "chunks/nested.js": code })).toThrow(/chunks\/nested.js/);
});

test("local imports, function timers and inert links remain valid", () => {
  verifyDist(base, {
    "sidepanel.html": '<a href="https://example.test/">source</a><script src="/panel.js"></script>',
    "panel.js": 'import("./local.js"); setTimeout(() => read(), 0)',
  });
});
