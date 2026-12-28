import { browser } from "wxt/browser";

// Chrome omits runtime.MessageSender.documentId for native side panels. A service worker
// message still has a browser-assigned WindowClient.id, stable for this document only.
const prove = "sidesloth-network-panel";
const ttl = 5000;

export async function panelProof(): Promise<string | undefined> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return;
  const { port1, port2 } = new MessageChannel();
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("changed")), ttl);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (typeof data === "string" && data.length === 36) resolve(data);
        else reject(Error("changed"));
      };
      worker.postMessage(prove, [port2]);
    });
  } finally {
    port1.close();
  }
}

const issued = new Map<string, { id: string; timer: ReturnType<typeof setTimeout> }>();

export function issuePanelProof(event: MessageEvent<unknown>) {
  const source = event.source;
  const [port] = event.ports;
  if (
    event.data !== prove ||
    !port ||
    !source ||
    !("id" in source) ||
    typeof source.id !== "string" ||
    !source.id ||
    !("url" in source) ||
    source.url !== browser.runtime.getURL("/sidepanel.html") ||
    !("type" in source) ||
    source.type !== "window"
  )
    return;
  const proof = crypto.randomUUID();
  issued.set(proof, {
    id: `client:${source.id}`,
    timer: setTimeout(() => issued.delete(proof), ttl),
  });
  port.postMessage(proof);
  port.close();
}

export function panelIdentity(documentId?: string, proof?: string) {
  const entry = proof && issued.get(proof);
  if (entry && proof) {
    clearTimeout(entry.timer);
    issued.delete(proof);
  }
  return documentId || (entry ? entry.id : undefined);
}
