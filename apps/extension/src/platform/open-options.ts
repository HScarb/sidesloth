// The gear button and "Manage model services": an options tab already open is
// brought forward, otherwise one is opened. Both Chrome and Edge are covered by
// looking the tab up first instead of relying on openOptionsPage's behaviour.
import { browser } from "wxt/browser";

export async function openOptions(hash = "#/models"): Promise<void> {
  const page = browser.runtime.getURL("/options.html");
  try {
    const open = (await browser.tabs.query({})).find((tab) => tab.url?.startsWith(page));
    if (open?.id !== undefined) {
      await browser.tabs.update(open.id, { active: true });
      if (open.windowId !== undefined)
        await browser.windows.update(open.windowId, { focused: true });
      return;
    }
    await browser.tabs.create({ url: `${page}${hash}` });
  } catch {
    await browser.runtime.openOptionsPage().catch(() => undefined);
  }
}
