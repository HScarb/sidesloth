import type { Browser, browser } from "wxt/browser";
import { standard, timeline } from "../../src/recording/timeline";

declare const chrome: typeof browser;
// Compiled into a separate test worker for this server's ephemeral port only.
declare const GALLERY: string;
const network = chrome.webRequest;

async function documentAt(tabId: number, windowId: number) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.windowId !== windowId || tab.incognito || tab.url !== `${GALLERY}/gallery`)
    throw new Error("Not the gallery");
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => location.href,
  });
  if (!frame?.documentId || frame.frameId !== 0 || frame.result !== tab.url)
    throw new Error("Gallery changed");
  return frame.documentId;
}

function observe(tabId: number, windowId: number, previous: string, reload: boolean) {
  let run: ReturnType<typeof timeline> | undefined;
  const start = (e: Browser.webRequest.OnBeforeRequestDetails): undefined => {
    run?.start(e);
  };
  const finish = (
    e:
      | Browser.webRequest.OnCompletedDetails
      | Browser.webRequest.OnBeforeRedirectDetails
      | Browser.webRequest.OnErrorOccurredDetails,
  ) => run?.finish(e);
  const filter: Browser.webRequest.RequestFilter = {
    tabId,
    urls: ["http://127.0.0.1/api/*"],
    types: ["xmlhttprequest"],
  };
  network.onBeforeRequest.addListener(start, filter, ["requestBody"]);
  network.onBeforeRedirect.addListener(finish, filter, ["responseHeaders"]);
  network.onCompleted.addListener(finish, filter, ["responseHeaders"]);
  network.onErrorOccurred.addListener(finish, filter);
  return {
    async bind() {
      const documentId = await documentAt(tabId, windowId);
      if (run || (previous === documentId) === reload)
        throw new Error("Unexpected gallery document");
      // No event from before validation is buffered for later attribution.
      run = timeline({ tabId, documentId, origin: GALLERY }, standard);
    },
    completed: () => run?.completed() ?? 0,
    stop() {
      const rows = run?.stop() ?? [];
      network.onBeforeRequest.removeListener(start);
      network.onBeforeRedirect.removeListener(finish);
      network.onCompleted.removeListener(finish);
      network.onErrorOccurred.removeListener(finish);
      return rows;
    },
  };
}

let active: ReturnType<typeof observe> | undefined;
export async function prepare(reload: boolean) {
  const tabs = await chrome.tabs.query({ url: `${GALLERY}/gallery` });
  const tab = tabs[0];
  if (tabs.length !== 1 || !tab?.id) throw new Error("Expected one gallery");
  const previous = await documentAt(tab.id, tab.windowId);
  if (active) throw new Error("Already recording");
  active = observe(tab.id, tab.windowId, previous, reload);
  try {
    if (reload) await chrome.tabs.reload(tab.id);
  } catch (error) {
    stop();
    throw error;
  }
}

export async function bind() {
  if (!active) throw new Error("No recording");
  const session = active;
  try {
    await session.bind();
  } catch (error) {
    if (session === active) stop();
    throw error;
  }
}

export const completed = () => active?.completed() ?? 0;
export function stop() {
  const session = active;
  active = undefined;
  return session?.stop() ?? [];
}
export function listening() {
  return [
    network.onBeforeRequest,
    network.onBeforeRedirect,
    network.onCompleted,
    network.onErrorOccurred,
  ].some((event) => event.hasListeners());
}
