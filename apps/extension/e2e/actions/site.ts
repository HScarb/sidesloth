// A site with a form, whose server counts what reaches it, and an Agent
// conversation about it in the real side panel.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page } from "@playwright/test";
import { askAgent, panelValues } from "../panel";
import { test as base } from "../provider";

export type Write = { method: string; path: string; body: string };

const FORM = `<!doctype html><title>员工登记</title><h2>员工登记</h2>
<form action="/save" method="post">
  <label>姓名<input name="name" required></label>
  <label>手机<input name="phone"></label>
  <label>部门<select name="dept"><option>市场部<option>研发部</select></label>
  <label><input type="checkbox" name="agree"> 信息属实</label>
  <button>提交</button>
</form><a href="/list" id="list">员工列表</a>`;

const PAGES: Record<string, string> = {
  "/new": FORM,
  "/list": "<title>员工列表</title><h2>员工列表</h2><p>共 3 人</p>",
  "/save": "<title>已保存</title><h2>已保存</h2><a href='/new'>再填一份</a>",
  "/crm":
    "<title>客户</title><h2>客户</h2><label>备注<input name=note></label><p>王芳 13900001111</p>",
};

type Site = {
  /** Two sites: another port is another origin. */
  hr: string;
  crm: string;
  writes: Write[];
  pages: Record<string, string>;
  /** Holds the answer to every write until it is called. */
  hold(): () => void;
};

/** Real servers: a tab the Agent opens is on its way before Playwright can route it. */
export async function serve(): Promise<Site & { close(): Promise<void> }> {
  const writes: Write[] = [];
  const pages = { ...PAGES };
  let held: Promise<void> | undefined;
  const servers = [0, 1].map(() =>
    createServer(async (request, response) => {
      const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
      const { method = "GET" } = request;
      let body = "";
      for await (const chunk of request) body += chunk;
      if (method !== "GET") {
        writes.push({ method, path: pathname, body });
        await held;
      }
      const page = pages[pathname];
      response.writeHead(page ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
      response.end(page);
    }),
  );
  const [hr = "", crm = ""] = await Promise.all(
    servers.map(async (server) => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }),
  );
  return {
    hr,
    crm,
    writes,
    pages,
    hold() {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;
      return resolve;
    },
    async close() {
      for (const server of servers) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  };
}

export const test = base.extend<{ site: Site }>({
  site: async ({ context, page, panelTab, triggerAction }, use) => {
    const site = await serve();
    try {
      for (const origin of [site.hr, site.crm])
        await context.route(`${origin}/**`, (route) => route.continue());
      await page.goto(`${site.hr}/new`);
      await page.bringToFront();
      await triggerAction(page);
      await expect.poll(() => panelValues(panelTab, "[data-access=granted]")).toHaveLength(1);
      await use(site);
    } finally {
      await site.close();
    }
  },
});

/** The refs in the last tool result, by the words of the control. */
export function refIn(body: string, words: string) {
  const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] };
  const text = messages.findLast((m) => m.role === "tool")?.content ?? "";
  const line = text.split("\n").find((l) => l.includes(words)) ?? "";
  const ref = /\[([a-z]+\d+)\]/.exec(line)?.[1];
  if (!ref) throw new Error(`No ref for ${words} in:\n${text}`);
  return ref;
}
/** What the last tool call returned, as the model reads it. */
export const resultIn = (body: string) =>
  (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages.findLast(
    (m) => m.role === "tool",
  )?.content ?? "";

export const ask = (helper: Page) => askAgent(helper, "Help me complete the registration form.");
export const card = (helper: Page) => panelValues(helper, "fieldset dl");

export async function stopWorker(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.stopAllWorkers");
  } finally {
    await session.detach();
  }
}
