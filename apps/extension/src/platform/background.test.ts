import { expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import background, { fromPanel } from "../../entrypoints/background";

test("a toolbar click opens the clicked tab's panel within the user gesture", async () => {
  const tab = await fakeBrowser.tabs.create({ url: "https://example.test/" });
  const open = vi.spyOn(fakeBrowser.sidePanel, "open").mockResolvedValue(undefined);
  const protect = vi
    .spyOn(fakeBrowser.storage.local, "setAccessLevel")
    .mockResolvedValue(undefined);
  vi.spyOn(fakeBrowser.permissions.onRemoved, "addListener").mockImplementation(() => {});
  vi.spyOn(fakeBrowser.runtime.onConnect, "addListener").mockImplementation(() => {});
  background.main();
  expect(protect).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  // Not awaited: open() must already have been called synchronously, inside the gesture.
  void fakeBrowser.action.onClicked.trigger(tab);
  expect(open).toHaveBeenCalledWith({ tabId: tab.id });
});

test("only this extension's side panel can send commands or observe an answer", () => {
  const sender = { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL("/sidepanel.html") };
  expect(fromPanel(sender)).toBe(true);
  expect(fromPanel({ ...sender, id: "another-extension" })).toBe(false);
  expect(fromPanel({ ...sender, url: "https://fixture.test/sidepanel.html" })).toBe(false);
  expect(fromPanel({ ...sender, url: `${sender.url}.fake` })).toBe(false);
  expect(fromPanel(undefined)).toBe(false);
});
