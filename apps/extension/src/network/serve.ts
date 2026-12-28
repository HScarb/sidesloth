import type { Browser } from "wxt/browser";
import { withDeadline } from "../platform/page-access";
import { type Target, target } from "../recording/target";
import { panelIdentity } from "./panel-proof";
import {
  commands,
  type Failure,
  from,
  hello,
  notify,
  PANEL,
  type Reply,
  type Request,
  SOURCE,
  type SourceReply,
  sourceReply,
} from "./protocol";

type Port = Browser.runtime.Port;
const probes = new Map<string, (port: Port) => void>();
const consuming = new Set<string>();

// runtime.connect fans out. Only the worker listens; never send commands over a broadcast port.
function probe(tabId: number, signal: AbortSignal) {
  return new Promise<Port | Failure>((resolve) => {
    const id = crypto.randomUUID();
    let match: Port | undefined;
    let failure: Failure | undefined;
    const candidates = new Map<Port, (data: unknown) => void>();
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      probes.delete(id);
      if (failure || signal.aborted) match = undefined;
      for (const [port, identify] of candidates) {
        port.onMessage.removeListener(identify);
        if (port !== match) port.disconnect();
      }
      resolve(match ?? failure ?? "offline");
    }
    const timer = setTimeout(finish, 150);
    signal.addEventListener("abort", finish);
    probes.set(id, (port) => {
      const identify = (message: unknown) => {
        if (port === match) {
          failure = "unavailable";
          return;
        }
        const info = hello.safeParse(message).data;
        if (!info || info.tabId !== tabId) return port.disconnect();
        if (match) failure = "unavailable";
        if (!info.supported) failure = "unsupported";
        match = port;
      };
      candidates.set(port, identify);
      port.onMessage.addListener(identify);
    });
    notify("network-probe", id);
  });
}

async function check(windowId: number, signal: AbortSignal, previous?: Target) {
  const page = await target(windowId, signal, previous, "network");
  signal.throwIfAborted();
  if (typeof page !== "string") return page;
  return page === "permission" || page === "changed" ? page : "unavailable";
}

function exchange(port: Port, request: Request, signal: AbortSignal) {
  return new Promise<SourceReply>((resolve, reject) => {
    const receive = (data: unknown) => {
      port.onMessage.removeListener(receive);
      const result = sourceReply.safeParse(data).data;
      if (result) resolve(result);
      else reject();
    };
    signal.addEventListener("abort", () => reject(), { once: true });
    port.onMessage.addListener(receive);
    port.postMessage(request);
  });
}

async function route(
  panelId: string,
  command: Request["command"],
  parent?: AbortSignal,
  retain?: (port: Port) => void,
): Promise<Reply | { type: "evidence"; text: string }> {
  const error = (code: Failure) => ({ type: "error", code }) as const;
  let source: Port | undefined;
  try {
    return await withDeadline(async (signal) => {
      const page = await check(command.windowId, signal);
      if (typeof page === "string") return error(page);
      const match = await probe(page.tabId, signal);
      if (typeof match === "string") return error(match);
      source = match;
      const bound = new AbortController();
      const abort = () => bound.abort();
      signal.addEventListener("abort", abort);
      match.onDisconnect.addListener(abort);
      const { documentId, tabId, origin } = page;
      if (command.type === "read") {
        const current = await check(command.windowId, signal, page);
        if (typeof current === "string") return error(current);
      }
      bound.signal.throwIfAborted();
      const result = await exchange(match, { panelId, documentId, command }, bound.signal);
      const verified = await check(command.windowId, signal, page);
      if (typeof verified === "string") return error(verified);
      if (bound.signal.aborted) return error("changed");
      if (result.type === "error") return result;
      if (retain) {
        match.onDisconnect.removeListener(abort);
        retain(match);
        source = undefined;
      }
      if (command.type === "inspect" && result.type === "inspected")
        return { type: "ready", documentId, tabId, origin } as const;
      if (
        (command.type === "read" && result.type === "snapshot") ||
        (command.type === "freeze" && result.type === "frozen") ||
        (command.type === "consume" && result.type === "evidence")
      )
        return result;
      return error("failed");
    }, parent);
  } catch {
    return error("failed");
  } finally {
    source?.disconnect();
  }
}

export function serveNetwork(port: Port): boolean {
  const panel = port.name === PANEL || port.name.startsWith(`${PANEL}:`);
  if (!panel && !port.name.startsWith(SOURCE)) return false;
  // Chrome omits documentId for DevTools. The per-page session must still exist on every call.
  if (!from(port.sender, panel ? "/sidepanel.html" : "/devtools.html")) {
    port.disconnect();
    return true;
  }
  if (!panel) {
    const accept = probes.get(port.name.slice(SOURCE.length));
    if (accept) accept(port);
    else port.disconnect();
    return true;
  }
  const panelId = panelIdentity(port.sender?.documentId, port.name.slice(PANEL.length + 1));
  if (!panelId) {
    port.disconnect();
    return true;
  }
  const lifetime = new AbortController();
  let busy = false;
  let source: Port | undefined;
  function close() {
    lifetime.abort();
    source?.disconnect();
    port.onDisconnect.removeListener(close);
    port.onMessage.removeListener(receive);
    port.disconnect();
  }
  function post(result: Reply) {
    if (lifetime.signal.aborted) return;
    try {
      port.postMessage(result);
    } catch {
      close();
    }
  }
  // Keep only an idle disconnect guard. No timers or keep-alive traffic during review.
  function retain(next: Port) {
    source?.disconnect();
    source = next;
    next.onDisconnect.addListener(() => {
      if (source === next) post({ type: "expired" });
    });
  }
  function receive(message: unknown) {
    const command = commands.safeParse(message).data;
    if (!command || busy || !panelId) return close();
    busy = true;
    void route(panelId, command, lifetime.signal, retain).then((result) => {
      busy = false;
      if (result.type !== "evidence") post(result);
    });
  }
  port.onMessage.addListener(receive);
  port.onDisconnect.addListener(close);
  return true;
}

export async function consumeNetwork(
  token: string,
  panelId: string,
  conversationId: string,
  recipient: string,
  windowId: number,
  newConversation: boolean,
): Promise<string | undefined> {
  if (!panelId || !recipient || !conversationId || consuming.has(token)) return;
  consuming.add(token);
  try {
    const result = await route(panelId, {
      type: "consume",
      token,
      conversationId,
      recipient,
      windowId,
      newConversation,
    });
    return result.type === "evidence" ? result.text : undefined;
  } finally {
    consuming.delete(token);
  }
}
