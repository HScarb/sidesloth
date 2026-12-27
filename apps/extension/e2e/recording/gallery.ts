import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test as base, chromium, type Page, type Worker } from "@playwright/test";
import { build } from "vite";

export function listRequest(page: number) {
  return {
    path: "/api/list",
    query: "?sort=asc&search=alpine-lake",
    method: "POST",
    body: JSON.stringify({ page, pageSize: 20, category: "mountains", collection: "Icefields" }),
  };
}

export async function list(page: Page, number: number) {
  await page.evaluate(async ({ path, query, method, body }) => {
    const response = await fetch(path + query, {
      method,
      headers: { "Content-Type": "application/json" },
      body,
    });
    await response.json();
  }, listRequest(number));
}

export async function gallery() {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const url = request.url ?? "";
    if (url === "/favicon.ico") return response.writeHead(204).end();
    hits.push(url);
    response.setHeader("Cache-Control", "no-store");
    if (url.startsWith("/api/") || url.startsWith("/_graphql/")) {
      if (request.headers["x-gallery-operation"])
        response.setHeader("X-Gallery-Trace", "frost-reply");
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Access-Control-Allow-Origin", "*");
      if (url.endsWith("?malformed")) return response.end("{");
      if (url.endsWith("?empty")) return response.end('{"items":null,"total":"0","PRIVATE":true}');
      if (url.endsWith("?stream")) {
        response.write("{");
        return;
      }
      const token = url.endsWith("?large") ? "x".repeat(512 * 1024) : "PRIVATE";
      response.end(JSON.stringify({ items: [{ title: "PRIVATE" }], total: 7, token }));
    } else {
      response.setHeader("Content-Type", "text/html");
      if (url === "/next") return response.end('<img src="/hold">');
      response.end(
        url === "/gallery"
          ? `<script>window.early = fetch('/api/filters?page=9').then(r => r.json())</script><iframe src="/child"></iframe>
             <div hidden><input type="password"><input autocomplete="one-time-code"><input autocomplete="cc-number"></div>`
          : "Local gallery",
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    hits,
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Site = Awaited<ReturnType<typeof gallery>>;
export const test = base.extend<{ site: Site; other: Site; worker: Worker }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies.
  site: async ({}, use) => {
    const site = await gallery();
    try {
      await use(site);
    } finally {
      await site.close();
    }
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture dependencies.
  other: async ({}, use) => {
    const other = await gallery();
    try {
      await use(other);
    } finally {
      await other.close();
    }
  },
  context: async ({ site }, use, info) => {
    const dir = info.outputPath("gallery-extension");
    await build({
      configFile: false,
      logLevel: "error",
      define: { GALLERY: JSON.stringify(site.origin) },
      build: {
        outDir: dir,
        lib: {
          entry: "apps/extension/e2e/recording/worker.ts",
          formats: ["iife"],
          name: "Trial",
          fileName: () => "worker.js",
        },
      },
    });
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Local gallery experiment",
        version: "1",
        permissions: ["scripting", "webRequest"],
        host_permissions: ["http://127.0.0.1/*"],
        background: { service_worker: "worker.js" },
      }),
    );
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      args: [
        `--disable-extensions-except=${dir}`,
        `--load-extension=${dir}`,
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      ],
    });
    try {
      await use(context);
    } finally {
      await context.close();
    }
  },
  worker: async ({ context }, use) => {
    await use(context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker")));
  },
});
