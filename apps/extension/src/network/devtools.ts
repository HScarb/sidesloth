import { browser } from "wxt/browser";
import { networkEvidence } from "../recording/share";
import { filterHAR } from "./filter";
import {
  from,
  notify,
  onNotice,
  type Request,
  request,
  SOURCE,
  type SourceReply,
} from "./protocol";
import type { Snapshot } from "./snapshot";

type Tools = {
  inspectedWindow?: { tabId: number };
  network?: { getHAR(callback: (log: unknown) => void): void };
};
type Session = {
  panelId: string;
  windowId: number;
  documentId: string;
  conversationId: string | null;
  view?: { snapshot: Snapshot; generation: string };
  grant?: { token: string; recipient: string; text: string };
  claim?: AbortController;
};

// Browser-owned HAR objects stay in this callback. Never resolve a promise with the raw log.
function read(network: NonNullable<Tools["network"]>, signal: AbortSignal) {
  return new Promise<Snapshot>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    network.getHAR((log) => {
      if (browser.runtime.lastError || signal.aborted) return reject();
      void filterHAR(log, signal).then(resolve, reject);
    });
  });
}

/** A worker can go idle during review. Only the inspected page's DevTools instance owns the original. */
export function listenNetwork(tools?: Tools) {
  const sessions = new Map<string, Session>();
  const pending = new Set<AbortController>();
  let reading = false;

  async function run(
    { panelId, documentId, command }: Request,
    controller: AbortController,
  ): Promise<SourceReply> {
    const { signal } = controller;
    const changed = { type: "error", code: "changed" } as const;
    const { windowId } = command;
    if (command.type === "consume") {
      for (const [id, session] of sessions) {
        const grant = session.grant;
        if (!grant || grant.token !== command.token || session.panelId !== panelId) continue;
        // Burn the token now, but keep cancellation live through the worker's final target check.
        delete session.grant;
        session.claim = controller;
        signal.addEventListener("abort", () => sessions.delete(id), { once: true });
        if (
          session.windowId !== windowId ||
          session.documentId !== documentId ||
          (session.conversationId === null) !== command.newConversation ||
          (session.conversationId !== null && session.conversationId !== command.conversationId) ||
          grant.recipient !== command.recipient
        )
          return changed;
        return { type: "evidence", text: grant.text };
      }
      return changed;
    }
    const id = command.session;
    const session = sessions.get(id);
    if (command.type === "inspect") {
      if (session) return changed;
      sessions.set(id, { panelId, documentId, windowId, conversationId: command.conversationId });
      return { type: "inspected" };
    }
    if (
      !session ||
      session.panelId !== panelId ||
      session.documentId !== documentId ||
      session.windowId !== windowId ||
      session.claim ||
      session.grant
    )
      return changed;
    if (reading) return { type: "error", code: "failed" };
    if (command.type === "freeze") {
      if (session.view?.generation !== command.generation) return changed;
      const text = networkEvidence(session.view.snapshot.rows, command.indices, command.fields);
      const token = crypto.randomUUID();
      session.grant = { text, token, recipient: command.recipient };
      delete session.view;
      return { type: "frozen", token, text };
    }
    if (!tools?.network) return { type: "error", code: "unsupported" };
    reading = true;
    try {
      const snapshot = await read(tools.network, signal);
      if (signal.aborted || sessions.get(id) !== session) return changed;
      session.view = { snapshot, generation: crypto.randomUUID() };
      return { type: "snapshot", ...session.view };
    } finally {
      reading = false;
    }
  }

  const off = onNotice(({ type, id }, sender) => {
    if (type === "network-release" && from(sender, "/sidepanel.html")) {
      const session = sessions.get(id);
      // A native panel has no sender.documentId. The random session is disclosed only on
      // release/expiry; this notice can cancel it but never read or consume anything.
      if (
        session &&
        (sender.documentId
          ? session.panelId === sender.documentId
          : session.panelId.startsWith("client:"))
      ) {
        session.claim?.abort();
        sessions.delete(id);
      }
      return;
    }
    if (type !== "network-probe" || !from(sender, "/background.js")) return;
    const port = browser.runtime.connect({ name: SOURCE + id });
    const controller = new AbortController();
    pending.add(controller);
    const { signal } = controller;
    const stop = () => controller.abort();
    const timeout = setTimeout(stop, 20_000);
    const post = (value: SourceReply | { tabId: number | undefined; supported: boolean }) => {
      try {
        if (!signal.aborted) port.postMessage(value);
      } catch {
        stop(); // Discovery may have ended before the callback port reached the worker.
      }
    };
    const receive = (data: unknown) => {
      port.onMessage.removeListener(receive);
      const action = request.safeParse(data).data;
      if (!action || tools?.inspectedWindow?.tabId !== tabId) return controller.abort();
      void run(action, controller)
        .then(post, () => post({ type: "error", code: "failed" }))
        .finally(() => clearTimeout(timeout));
    };
    signal.addEventListener("abort", () => {
      clearTimeout(timeout);
      pending.delete(controller);
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(stop);
      port.disconnect();
    });
    port.onDisconnect.addListener(stop);
    port.onMessage.addListener(receive);
    const tabId = tools?.inspectedWindow?.tabId;
    post({ tabId, supported: typeof tools?.network?.getHAR === "function" });
  });

  function close() {
    window.removeEventListener("pagehide", close);
    off();
    for (const controller of pending) controller.abort();
    for (const id of sessions.keys()) notify("network-expired", id);
    sessions.clear();
  }
  window.addEventListener("pagehide", close);
  return close;
}
