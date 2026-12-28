import { type Browser, browser } from "wxt/browser";
import { networkEvidence } from "../recording/share";
import type { Field } from "../recording/timeline";
import { panelProof } from "./panel-proof";
import {
  type Command,
  type Failure,
  from,
  notify,
  onNotice,
  PANEL,
  type Reply,
  reply,
} from "./protocol";
import type { Snapshot } from "./snapshot";

export type NetworkClient = {
  inspect(): Promise<{ origin: string }>;
  read(): Promise<Snapshot>;
  freeze(indices: number[], fields: Field[], recipient: string, preview: string): Promise<string>;
  close(): void;
};

type Ready = Extract<Reply, { type: "ready" }>;

function watch(page: Ready, windowId: number, expire: () => void) {
  const { tabs, permissions } = browser;
  const removed = (id: number) => {
    if (id === page.tabId) expire();
  };
  const replaced = (_: number, id: number) => removed(id);
  const activated = (info: { windowId: number; tabId: number }) => {
    if (info.windowId === windowId && info.tabId !== page.tabId) expire();
  };
  const revoked = (info: Browser.permissions.Permissions) => {
    if (info.origins?.length) expire();
  };
  const updated = (tabId: number, change: Browser.tabs.OnUpdatedInfo) => {
    if (tabId !== page.tabId) return;
    if (change.discarded) return expire();
    // A History API change can also cause tabs.onUpdated. Compare documents, not URLs.
    if (change.status !== "complete" && !change.url) return;
    void browser.scripting
      .executeScript({ target: { tabId }, func: () => true })
      .then(([frame]) => {
        if (frame?.documentId !== page.documentId || frame.frameId !== 0) expire();
      }, expire);
  };
  tabs.onUpdated.addListener(updated);
  tabs.onActivated.addListener(activated);
  tabs.onRemoved.addListener(removed);
  tabs.onDetached.addListener(removed);
  tabs.onReplaced.addListener(replaced);
  permissions.onRemoved.addListener(revoked);
  return () => {
    tabs.onUpdated.removeListener(updated);
    tabs.onActivated.removeListener(activated);
    tabs.onRemoved.removeListener(removed);
    tabs.onDetached.removeListener(removed);
    tabs.onReplaced.removeListener(replaced);
    permissions.onRemoved.removeListener(revoked);
  };
}

export function connectNetwork(
  windowId: number,
  conversationId: string | null,
  onExpired: () => void,
): NetworkClient {
  const session = crypto.randomUUID();
  let port: Browser.runtime.Port | undefined;
  let waiting: ((response: Reply) => void) | undefined;
  let page: Ready | undefined;
  let view: Extract<Reply, { type: "snapshot" }> | undefined;
  let unwatch: (() => void) | undefined;
  let closed = false;
  let frozen = false;
  const off = onNotice(({ type, id }, sender) => {
    if (type === "network-expired" && session === id && from(sender, "/devtools.html")) expire();
  });
  window.addEventListener("pagehide", close);

  function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener("pagehide", close);
    unwatch?.();
    off();
    view = undefined;
    waiting?.({ type: "error", code: "changed" });
    port?.disconnect();
    port = undefined;
    notify("network-release", session);
  }
  function expire() {
    if (closed) return;
    close();
    onExpired();
  }

  function connect(proof?: string) {
    const channel = browser.runtime.connect({ name: proof ? `${PANEL}:${proof}` : PANEL });
    channel.onDisconnect.addListener(() => {
      if (port !== channel) return;
      // MV3 can stop an idle worker. Reconnect on the next user action, never replay an in-flight request.
      port = undefined;
      waiting?.({ type: "error", code: "changed" });
    });
    channel.onMessage.addListener((message: unknown) => {
      if (port !== channel) return;
      const result = reply.safeParse(message).data;
      if (result?.type === "expired") return expire();
      waiting?.(result ?? { type: "error", code: "failed" });
    });
    return channel;
  }

  async function send(command: Command): Promise<Reply> {
    if (closed || frozen) throw Error("changed");
    if (waiting) throw Error("failed");
    if (!port) {
      const proof = await panelProof();
      if (closed || frozen) throw Error("changed");
      if (waiting) throw Error("failed");
      port ??= connect(proof);
    }
    const result = await new Promise<Reply>((resolve) => {
      const fail = (code: Failure) => waiting?.({ type: "error", code });
      const timer = setTimeout(() => {
        port?.disconnect();
        port = undefined;
        fail("failed");
      }, 20_000);
      waiting = (value) => {
        clearTimeout(timer);
        waiting = undefined;
        resolve(value);
      };
      try {
        port?.postMessage(command);
      } catch {
        fail("unavailable");
      }
    });
    if (closed) throw Error("changed");
    if (result.type === "error") throw Error(result.code);
    return result;
  }

  return {
    async inspect() {
      if (closed || frozen) throw Error("changed");
      if (page) return { origin: page.origin };
      const result = await send({ type: "inspect", session, windowId, conversationId });
      if (result.type !== "ready") throw Error("failed");
      page = result;
      unwatch = watch(page, windowId, expire);
      return { origin: page.origin };
    },
    async read() {
      if (!page) throw Error("changed");
      const result = await send({ type: "read", session, windowId });
      if (result.type !== "snapshot") throw Error("failed");
      view = result;
      return result.snapshot;
    },
    async freeze(indices, fields, recipient, preview) {
      if (!view) throw Error("changed");
      try {
        if (networkEvidence(view.snapshot.rows, indices, fields) !== preview) throw Error();
      } catch {
        throw Error("failed");
      }
      const result = await send({
        type: "freeze",
        session,
        windowId,
        generation: view.generation,
        indices,
        fields,
        recipient,
      });
      if (result.type !== "frozen" || result.text !== preview) {
        close();
        throw Error("changed");
      }
      view = undefined;
      frozen = true;
      return result.token;
    },
    close,
  };
}
