// node bench/perf/devtools-network.ts chrome | msedge. Never load this probe into a real profile.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { withPeak } from "../report/memory.ts";

const site = "http://fixture.test";
const gallery = `${site}/gallery`;
const html = `<!doctype html><button>Fetch</button><button>XHR</button>
<script>
const [first, second] = document.querySelectorAll('button');
first.onclick = async () => { await (await fetch('/same')).text(); first.disabled = true; };
second.onclick = () => {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', '/same');
  xhr.onload = () => { second.disabled = true; };
  xhr.send();
};
if (top === self) {
  const frame = document.createElement('iframe');
  frame.src = location.href;
  document.body.append(frame);
}
</script>`;

type Entry = {
  request: { method: string; url: string };
  _resourceType?: string;
  pageref?: string;
  _initiator?: { type?: string; stack?: { callFrames?: object[] } };
};
type Port = {
  name: string;
  postMessage(data: unknown): void;
  onMessage: {
    addListener(fn: (data: unknown) => void): void;
    removeListener(fn: (data: unknown) => void): void;
  };
};
declare const chrome: {
  devtools: {
    inspectedWindow: { tabId: number };
    network: { getHAR(fn: (log: { entries: Entry[] }) => void): void };
  };
  runtime: {
    connect(options: { name: string }): Port;
    onConnect: { addListener(fn: (port: Port) => void): void };
  };
  windows: { create(options: { url: string }): Promise<{ id: number; tabs: { id: number }[] }> };
};

// Runs only in the disposable devtools_page. Return field names and comparisons, never the log.
function probe() {
  const port = chrome.runtime.connect({ name: String(chrome.devtools.inspectedWindow.tabId) });
  let calls = 0;
  port.onMessage.addListener((command) => {
    if (command === "count") return port.postMessage(calls);
    // Independent port stress sample: 500 fake strings just under 5 MiB, unrelated to the HAR.
    if (command === "copy") {
      return port.postMessage(Array.from({ length: 500 }, (_, i) => String(i).padEnd(10482, "x")));
    }
    if (command !== "read") return;
    calls++;
    chrome.devtools.network.getHAR(({ entries }) => {
      const same = entries.filter((e) => e.request.url === "http://fixture.test/same");
      const count = (path: string) =>
        entries.filter((e) => e.request.url === `http://fixture.test/${path}`).length;
      const keys = (item?: object) => Object.getOwnPropertyNames(item ?? {}).sort();
      const fields = (e: Entry) => ({
        entry: keys(e),
        request: keys(e.request),
        initiator: keys(e._initiator),
        stack: keys(e._initiator?.stack),
        callFrame: keys(e._initiator?.stack?.callFrames?.[0]),
      });
      port.postMessage({
        calls,
        entries: entries.length,
        other: count("other"),
        large: count("large"),
        pages: [count("api/gallery?page=1&limit=4"), count("api/gallery?page=2&limit=4")],
        shapes: [...new Set(same.map((e) => JSON.stringify(fields(e))))].map((s) => JSON.parse(s)),
        rows: same.map((e) => ({
          method: e.request.method,
          type: e._resourceType,
          initiator: e._initiator?.type,
          pageGroup: e.pageref ? same.findIndex((x) => x.pageref === e.pageref) : null,
        })),
      });
    });
  });
}

declare global {
  interface Window {
    ports: Map<number, Port>;
    copies?: unknown[];
  }
}

function inspect(control: Page, id: number, command: "count" | "read" | "copy") {
  return control.evaluate(
    ({ id, command }) => {
      const port = window.ports.get(id);
      if (!port) throw new Error("DevTools did not connect");
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("No DevTools callback")), 15000);
        const receive = (result: unknown) => {
          clearTimeout(timer);
          port.onMessage.removeListener(receive);
          if (command === "copy") {
            window.copies = [result, structuredClone(result)];
            resolve(JSON.stringify(result).length);
          } else resolve(result);
        };
        port.onMessage.addListener(receive);
        port.postMessage(command);
      });
    },
    { id, command },
  );
}

async function pair(page: Page, child: boolean) {
  const frame = child ? page.frameLocator("iframe") : page;
  for (const name of ["Fetch", "XHR"]) {
    const button = frame.getByRole("button", { name });
    await button.click();
    await expect(button).toBeDisabled();
  }
}

async function run(channel: string, dir: string) {
  const path = join(dir, "extension");
  mkdirSync(path);
  writeFileSync(
    join(path, "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "HAR provenance fixture",
      version: "1",
      devtools_page: "probe.html",
    }),
  );
  writeFileSync(join(path, "probe.html"), '<script src="probe.js"></script>');
  writeFileSync(join(path, "probe.js"), `(${probe.toString()})();`);
  writeFileSync(join(path, "control.html"), "<!doctype html><title>Test controller</title>");
  const profile = join(dir, "profile");
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(
    join(profile, "Default", "Preferences"),
    JSON.stringify({
      devtools: { preferences: { "network-log.preserve-log": "true" } },
    }),
  );
  const context = await chromium.launchPersistentContext(profile, {
    channel,
    headless: false,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  try {
    const browser = context.browser();
    assert(browser);
    console.log(channel, browser.version());
    const cdp = await browser.newBrowserCDPSession();
    const extension = await cdp.send("Extensions.loadUnpacked", { path });
    const control = await context.newPage();
    await control.goto(`chrome-extension://${extension.id}/control.html`);
    await control.evaluate(() => {
      window.ports = new Map();
      chrome.runtime.onConnect.addListener((port) => window.ports.set(Number(port.name), port));
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== site) return route.abort();
      return url.href === gallery
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.fulfill({ contentType: "text/plain", body: "ok" });
    });
    async function open(name: string) {
      const url = `${site}/${name}`;
      const win = await control.evaluate((url) => chrome.windows.create({ url }), url);
      const tab = win.tabs[0];
      assert(tab);
      await expect.poll(() => context.pages().some((p) => p.url() === url)).toBe(true);
      const page = context.pages().find((p) => p.url() === url);
      assert(page);
      const { targetInfos } = await cdp.send("Target.getTargets");
      const target = targetInfos.find((t) => t.type === "page" && t.url === url);
      assert(target);
      await cdp.send("Target.openDevTools", { targetId: target.targetId, panelId: "network" });
      await control.waitForFunction((id) => window.ports.has(id), tab.id, { timeout: 10000 });
      return { page, windowId: win.id, id: tab.id };
    }
    const a = await open("a");
    const b = await open("b");
    assert.notEqual(a.windowId, b.windowId);
    assert.notEqual(a.id, b.id);
    await b.page.evaluate(async () => (await fetch("/other")).text());
    await a.page.goto(gallery);
    await pair(a.page, false);
    await a.page.reload();
    await pair(a.page, false);
    await pair(a.page, true);
    await a.page.evaluate(async () => {
      for (const n of [1, 2]) await (await fetch(`/api/gallery?page=${n}&limit=4`)).text();
    });
    assert.equal(await inspect(control, a.id, "count"), 0);
    const report = await inspect(control, a.id, "read");
    console.log(JSON.stringify(report));
    assert.equal(await inspect(control, b.id, "count"), 0);
    const other = await inspect(control, b.id, "read");
    console.log(JSON.stringify(other));
    expect(other).toMatchObject({ calls: 1, other: 1, pages: [0, 0], rows: [] });
    const pairRows = (pageGroup: number) =>
      ["fetch", "xhr"].map((type) => ({
        method: "GET",
        type,
        initiator: "script",
        pageGroup,
      }));
    expect(report).toMatchObject({
      calls: 1,
      other: 0,
      pages: [1, 1],
      // Ground truth is the click sequence, not something inferred from the HAR.
      // Previous top, current top, current iframe: the last two pairs collide.
      rows: [...pairRows(0), ...pairRows(2), ...pairRows(2)],
    });
    assert.doesNotMatch(
      JSON.stringify(report),
      /frameId|documentId|loaderId/i,
      "New attribution fields: reassess the gate before changing the conclusion",
    );
    console.log("BLOCKED: shared pageref and no frame/document binding");

    // Separate read after 600 x 16 KiB synthetic POSTs. No postData crosses the port.
    await a.page.evaluate(async () => {
      const body = "x".repeat(16384);
      for (let batch = 0; batch < 60; batch++) {
        await Promise.all(
          Array.from({ length: 10 }, async () => {
            await (await fetch("/large", { method: "POST", body })).text();
          }),
        );
      }
    });
    const read = await withPeak(context, () => inspect(control, a.id, "read"));
    expect(read.value).toMatchObject({ calls: 2, large: 600 });
    const copy = await withPeak(context, () => inspect(control, a.id, "copy"));
    assert.equal(copy.value, 5242501);
    const released = await withPeak(context, async () => {
      await control.close();
      await a.page.close();
      await b.page.close();
    });
    const after = await withPeak(context, async () => {});
    console.log(
      JSON.stringify({
        readPeak: read.peakMB,
        readIncrease: read.increaseMB,
        copy,
        released,
        after: after.peakMB,
      }),
    );
  } finally {
    await context.close();
  }
}

const channel = process.argv[2];
assert(channel === "chrome" || channel === "msedge" || channel === "chromium");
const dir = mkdtempSync(join(tmpdir(), "network-probe-"));
try {
  await run(channel, dir);
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
