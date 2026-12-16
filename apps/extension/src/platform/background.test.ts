import { expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import background from "../../entrypoints/background";

test("a toolbar click opens the clicked tab's panel within the user gesture", async () => {
  const tab = await fakeBrowser.tabs.create({ url: "https://example.test/" });
  const open = vi.spyOn(fakeBrowser.sidePanel, "open").mockResolvedValue(undefined);
  background.main();
  fakeBrowser.action.onClicked.trigger(tab);
  expect(open).toHaveBeenCalledWith({ tabId: tab.id });
});
