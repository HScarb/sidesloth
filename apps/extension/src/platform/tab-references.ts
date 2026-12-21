import type { AgentTab } from "@sidesloth/core";
import { browser } from "wxt/browser";
import { site } from "./page-access";
import { hasOrigin } from "./settings";

export async function referenceTabs(windowId: number, selected?: readonly AgentTab[]) {
  const tabs = selected
    ? await Promise.all(selected.map(({ tabId }) => browser.tabs.get(tabId).catch(() => undefined)))
    : await browser.tabs.query({ windowId });
  const grants = new Map<string, Promise<boolean>>();
  const rows = await Promise.all(
    tabs.map(async (tab): Promise<AgentTab | undefined> => {
      if (tab?.windowId !== windowId || tab.id === undefined) return;
      const url = tab.url ?? "";
      const origin = site(url);
      if (origin && !grants.has(origin)) grants.set(origin, hasOrigin(origin));
      return {
        tabId: tab.id,
        url,
        title: tab.title ?? "",
        loaded: !tab.discarded && tab.status !== "unloaded",
        access: !origin ? "unsupported" : (await grants.get(origin)) ? "granted" : "needs-grant",
      };
    }),
  );
  return rows.filter((tab) => tab !== undefined);
}
