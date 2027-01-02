import { expect, test } from "vitest";
import base from "../apps/extension/manifest.permissions.json";
import { verifyDist } from "./verify-dist";

test("the build keeps exactly the approved permissions, including tabs", () => {
  verifyDist(base, {});
  expect(base).toMatchObject({ host_permissions: ["<all_urls>"] });
  expect(base).not.toHaveProperty("optional_host_permissions");
  const withoutTabs = base.permissions.filter((permission) => permission !== "tabs");
  expect(() => verifyDist({ ...base, permissions: withoutTabs }, {})).toThrow(/permissions/);
});

const described = { ...base, description: "__MSG_app_description__" };
const locale = (message: string) => JSON.stringify({ app_description: { message } });
const locales = {
  "_locales/en/messages.json": locale("Reads pages"),
  "_locales/zh_CN/messages.json": locale("读网页"),
};

test("the store description is localized and fits the 132 character limit", () => {
  const manifest = { ...described, devtools_page: "devtools.html" };
  const files = { "manifest.json": "{}", "devtools.html": "<p></p>", ...locales };
  verifyDist(manifest, files);
  expect(() => verifyDist({ ...manifest, description: undefined }, files)).toThrow(/description/);
  for (const message of ["", " ", "x".repeat(133)]) {
    expect(() =>
      verifyDist(manifest, { ...files, "_locales/zh_CN/messages.json": locale(message) }),
    ).toThrow(/zh_CN.*description/);
  }
  verifyDist(manifest, { ...files, "_locales/en/messages.json": locale("x".repeat(132)) });
});

test("the packaged Network entry must point to the bundled DevTools page", () => {
  const files = {
    ...locales,
    "manifest.json": "{}",
    "devtools.html": '<script type="module" src="/chunks/devtools.js"></script>',
  };
  const manifest = { ...described, devtools_page: "devtools.html" };
  verifyDist(manifest, files);
  expect(() => verifyDist(manifest, { "manifest.json": "{}" })).toThrow(/devtools/);
  expect(() => verifyDist(base, files)).toThrow(/devtools/);
  expect(() => verifyDist({ ...base, devtools_page: "https://example.test/" }, files)).toThrow(
    /devtools/,
  );
});

test("recording has non-blocking webRequest from installation", () => {
  expect(base.permissions).toContain("webRequest");
  expect(base.permissions).not.toContain("webRequestBlocking");
  expect(base).not.toHaveProperty("optional_permissions");
});

const withoutRecording = base.permissions.filter((permission) => permission !== "webRequest");
test.each([
  { permissions: [...base.permissions, "history"] },
  { permissions: withoutRecording },
  { permissions: withoutRecording, optional_permissions: ["webRequest"] },
  { permissions: [...base.permissions, "webRequestBlocking"] },
  { permissions: [...base.permissions, "debugger"] },
  { optional_permissions: ["webRequest", "webRequestBlocking"] },
  { optional_permissions: ["webRequest", "debugger"] },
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

test("the catalog may identify a host, not supply a gateway URL", () => {
  const hosts = { "ai-gateway.vercel.sh": [["", "vercel"]] };
  const file = (data: object) => ({ "model-catalog.json": JSON.stringify(data) });
  verifyDist(base, file({ hosts }));
  expect(() => verifyDist(base, file({ hosts, url: "https://ai-gateway.vercel.sh/v1" }))).toThrow(
    /gateway/,
  );
  expect(() => verifyDist(base, { "code.js": JSON.stringify({ hosts }) })).toThrow(/gateway/);
});

test("local imports, function timers and inert links remain valid", () => {
  verifyDist(base, {
    "sidepanel.html": '<a href="https://example.test/">source</a><script src="/panel.js"></script>',
    "panel.js": 'import("./local.js"); setTimeout(() => read(), 0)',
  });
});

test("a known dependency hit passes only in its own file, and a stale entry fails", () => {
  const hit = { file: /^reader\.js$/, match: ".src=`https://", source: "test" };
  const code = "o.src=`https://www.youtube.com/embed/id`";
  verifyDist(base, { "reader.js": code }, [hit]);
  expect(() => verifyDist(base, { "highlight.js": code }, [hit])).toThrow(/highlight.js/);
  expect(() => verifyDist(base, { "reader.js": `${code};eval("x")` }, [hit])).toThrow(/eval/);
  expect(() => verifyDist(base, { "reader.js": "clean" }, [hit])).toThrow(/no longer found/);
});

test("the classic background worker never imports code on demand", () => {
  expect(() => verifyDist(base, { "background.js": 'import("./local.js")' })).toThrow(/background/);
});
