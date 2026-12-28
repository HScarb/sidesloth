import { afterEach, expect, test, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { issuePanelProof, panelIdentity } from "./panel-proof";

function issue(id: string, path = "/sidepanel.html", type = "window") {
  const postMessage = vi.fn();
  issuePanelProof({
    data: "sidesloth-network-panel",
    source: { id, url: fakeBrowser.runtime.getURL(path), type },
    ports: [{ postMessage, close: vi.fn() }],
  } as unknown as MessageEvent);
  return postMessage.mock.calls[0]?.[0] as string | undefined;
}

afterEach(() => vi.useRealTimers());

test("native panel proofs bind only one browser client and expire even when unused", () => {
  vi.useFakeTimers();
  const first = issue("first");
  const next = issue("first");
  expect(next).not.toBe(first);
  expect(panelIdentity(undefined, first)).toBe("client:first");
  expect(panelIdentity(undefined, first)).toBeUndefined();
  expect(panelIdentity(undefined, next)).toBe("client:first");
  expect(panelIdentity(undefined, issue("second"))).toBe("client:second");
  const stale = issue("first");
  vi.advanceTimersByTime(5001);
  expect(panelIdentity(undefined, stale)).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

test("only the exact extension panel can obtain a proof; a real sender document wins", () => {
  for (const path of ["/devtools.html", "/options.html", "/sidepanel.html?other"]) {
    expect(issue("other", path)).toBeUndefined();
  }
  expect(issue("worker", "/sidepanel.html", "worker")).toBeUndefined();
  expect(issue("")).toBeUndefined();
  expect(panelIdentity(undefined, crypto.randomUUID())).toBeUndefined();
  const proof = issue("first");
  expect(panelIdentity("direct", proof)).toBe("direct");
  expect(panelIdentity(undefined, proof)).toBeUndefined();
});
