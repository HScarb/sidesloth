import { expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import background, { accepts, fromOptions, fromPanel } from "../../entrypoints/background";

test("a toolbar or menu click opens the clicked tab's panel within the user gesture", async () => {
  const tab = await fakeBrowser.tabs.create({ url: "https://example.test/" });
  const open = vi.spyOn(fakeBrowser.sidePanel, "open").mockResolvedValue(undefined);
  const protect = vi
    .spyOn(fakeBrowser.storage.local, "setAccessLevel")
    .mockResolvedValue(undefined);
  vi.spyOn(fakeBrowser.permissions.onRemoved, "addListener").mockImplementation(() => {});
  vi.spyOn(fakeBrowser.permissions.onAdded, "addListener").mockImplementation(() => {});
  vi.spyOn(fakeBrowser.runtime.onConnect, "addListener").mockImplementation(() => {});
  const menu = vi
    .spyOn(fakeBrowser.contextMenus.onClicked, "addListener")
    .mockImplementation(() => {});
  background.main();
  expect(protect).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
  // Not awaited: open() must already have been called synchronously, inside the gesture.
  void fakeBrowser.action.onClicked.trigger(tab);
  expect(open).toHaveBeenCalledWith({ tabId: tab.id });

  open.mockClear();
  const onClicked = menu.mock.calls[0]?.[0];
  const click = { menuItemId: "add-excerpt", editable: false, pageUrl: tab.url ?? "" };
  onClicked?.({ ...click, selectionText: " Selected words " }, tab);
  expect(open).toHaveBeenCalledWith({ tabId: tab.id });
  const key = `panel:excerpt:${tab.windowId}`;
  const waiting = async () => (await fakeBrowser.storage.session.get(key))[key];
  const source = { tabId: tab.id, url: tab.url, at: expect.any(Number) };
  await vi.waitFor(async () =>
    expect(await waiting()).toMatchObject({ ...source, text: "Selected words" }),
  );
  onClicked?.({ ...click, editable: true, selectionText: "typed by the reader" }, tab);
  await vi.waitFor(async () => expect(await waiting()).toMatchObject({ ...source, text: "" }));
});

test("only this extension's side panel can send commands or observe an answer", () => {
  const sender = { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL("/sidepanel.html") };
  expect(fromPanel(sender)).toBe(true);
  expect(fromPanel({ ...sender, id: "another-extension" })).toBe(false);
  expect(fromPanel({ ...sender, url: "https://fixture.test/sidepanel.html" })).toBe(false);
  expect(fromPanel({ ...sender, url: `${sender.url}.fake` })).toBe(false);
  expect(fromPanel(undefined)).toBe(false);
});

test("the options page may only clear conversations; its hash does not matter", () => {
  const url = `${fakeBrowser.runtime.getURL("/options.html")}#/data`;
  const options = { id: fakeBrowser.runtime.id, url };
  expect(fromOptions(options)).toBe(true);
  expect(fromPanel(options)).toBe(false);
  expect(fromOptions({ ...options, url: url.replace("options.html", "options.html.fake") })).toBe(
    false,
  );
  expect(fromOptions({ ...options, id: "another-extension" })).toBe(false);
  expect(accepts(options, { type: "clear" })).toBe(true);
  expect(accepts(options, { type: "running" })).toBe(false);
  expect(accepts(options, { type: "delete", id: "a" })).toBe(false);
  const panel = { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL("/sidepanel.html") };
  expect(accepts(panel, { type: "delete", id: "a" })).toBe(true);
});
