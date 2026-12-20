import { expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import background from "../../entrypoints/background";

test("a toolbar click opens the clicked tab's panel within the user gesture", async () => {
  const tab = await fakeBrowser.tabs.create({ url: "https://example.test/" });
  const open = vi.spyOn(fakeBrowser.sidePanel, "open").mockResolvedValue(undefined);
  const protect = vi
    .spyOn(fakeBrowser.storage.local, "setAccessLevel")
    .mockResolvedValue(undefined);
  background.main();
  expect(protect).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  // Not awaited: open() must already have been called synchronously, inside the gesture.
  void fakeBrowser.action.onClicked.trigger(tab);
  expect(open).toHaveBeenCalledWith({ tabId: tab.id });
});
