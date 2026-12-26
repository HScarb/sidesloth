import { createContext, createSignal, onSettled } from "solid-js";
import { type Browser, browser } from "wxt/browser";
import type { Chat } from "../../chat/chat";
import type { ActiveRecording } from "../../chat/types";
import { type Command, RECORDING_PORT, type Update } from "../../recording/protocol";
import type { Field } from "../../recording/timeline";

type Target = { origin: string; tabId: number };
type Approval = Target & { answerId: string; approvalId: string; upgrade: boolean };
type Intent = (Approval & { previous?: Field[] }) | (Target & { manual: true });
type Selection = { origin: string; fields: Field[] };
export type Result = Extract<Update, { type: "result" }> & Selection & { detached?: true };
export type Panel =
  | Extract<Update, { type: "grant" | "error" | "preparing" }>
  | (Extract<Update, { type: "ready" }> & { intent?: Intent })
  | { type: "inspecting" | "asking" | "stopping" }
  | Result;
type State = Panel | { type: "live"; count: number; origin: string };
export const RecordingActions =
  createContext<Pick<ReturnType<typeof createRecording>, "review" | "takeOver">>();

/** A port is one offer, never reused or reattached when the chat changes. */
export function createRecording(chat: () => Chat) {
  const [state, setState] = createSignal<State | null>(null);
  let port: Browser.runtime.Port | undefined;
  let disconnect: (() => void) | undefined;
  let selection: Selection | undefined;
  let stopping = false;
  let original = () => false;

  function release() {
    port = undefined;
    selection = undefined;
    stopping = false;
    disconnect?.();
    disconnect = undefined;
  }
  onSettled(() => release);

  function finish(next: Panel | null) {
    release();
    setState(next);
  }
  const interrupted = () => finish({ type: "error", reason: "interrupted" });
  const changed = () => finish({ type: "error", reason: "changed" });
  function send(command: Command) {
    try {
      port?.postMessage(command);
    } catch {
      interrupted();
    }
  }

  async function open(intent?: Intent) {
    if (port || state()) return;
    const { draftSignal, state: panel } = chat();
    const conversationId = panel.conversationId;
    original = () => !draftSignal?.aborted && conversationId === panel.conversationId;
    setState({ type: "inspecting" });
    let current: Browser.runtime.Port;
    try {
      current = browser.runtime.connect({ name: RECORDING_PORT });
    } catch {
      return interrupted();
    }
    port = current;
    const dropped = () => {
      if (port === current) interrupted();
    };
    const receive = (update: Update) => {
      if (port !== current) return;
      if (update.type === "error") return finish(update);
      if (update.type === "grant" && !selection) return setState(update);
      if (update.type === "ready" && !selection) {
        if (intent && (intent.tabId !== update.tabId || intent.origin !== update.origin))
          return changed();
        return setState({ ...update, ...(intent && { intent }) });
      }
      if (!selection) return;
      if (update.type === "result") {
        if (update.savedId && original()) chat().attachRecording(update.savedId);
        return finish({ ...update, ...selection });
      }
      if (stopping) return;
      if (update.type === "preparing") setState(update);
      if (update.type === "live") setState({ ...update, origin: selection.origin });
    };
    current.onDisconnect.addListener(dropped);
    current.onMessage.addListener(receive);
    disconnect = () => {
      current.onDisconnect.removeListener(dropped);
      current.onMessage.removeListener(receive);
      current.disconnect();
    };
    try {
      if (intent && panel.target?.tabId !== intent.tabId) await chat().activateRef(intent.tabId);
      const { id } = await browser.windows.getCurrent();
      if (port !== current) return;
      if (id === undefined) return finish({ type: "error", reason: "unavailable" });
      send({ type: "inspect", windowId: id, ...(conversationId && { conversationId }) });
    } catch {
      if (port === current) interrupted();
    }
  }

  async function start(fields: Field[], reload: boolean, recipient?: string) {
    const current = port;
    const offer = state();
    if (
      !current ||
      !offer ||
      (offer.type !== "grant" && offer.type !== "ready") ||
      selection ||
      fields.includes("schema")
    )
      return;
    // Take the offer synchronously before Solid commits a second click.
    selection = { origin: offer.origin, fields };
    if (offer.type === "grant") {
      setState({ type: "asking" });
      let allowed = false;
      try {
        allowed = await browser.permissions.request({ permissions: ["webRequest"] });
      } catch {
        // A dismissed or failed prompt is not a grant.
      }
      if (port !== current) return;
      return finish({ type: "error", reason: allowed ? "restart" : "permission" });
    }
    const { intent, origin, tabId, token } = offer;
    const approval = intent && "approvalId" in intent ? intent : undefined;
    if (!original()) return changed();
    const refresh = !!(!approval?.upgrade && offer.reloadAllowed && reload);
    if (!approval && !recipient) return send({ type: "start", fields, reload: refresh });
    if (!recipient || !disconnect || recipient !== chat().recordingRecipient()?.recipient)
      return changed();
    const capture = { fields, token, recipient, reload: refresh };
    // Keep the offer connected until the background can consume its single-use token.
    const closeOffer = disconnect;
    disconnect = undefined;
    finish(null);
    if (approval) {
      try {
        await chat().decide(approval.answerId, approval.approvalId, true, false, capture);
      } finally {
        closeOffer();
      }
      return;
    }
    const expire = () => chat().expireRecording(token);
    const cancel = () => {
      current.onDisconnect.removeListener(expire);
      closeOffer();
    };
    current.onDisconnect.addListener(expire);
    if (!chat().configureRecording(capture, tabId, origin, cancel)) {
      cancel();
      changed();
    }
  }

  function review(request: Approval) {
    const previous = chat().state.recordings?.find(
      (item) => item.answerId === request.answerId && item.tabId === request.tabId,
    )?.fields;
    if (request.upgrade && !previous) return;
    return open({ ...request, ...(request.upgrade && { previous }) });
  }
  async function takeOver(
    item: Pick<ActiveRecording, "id" | "answerId" | "runId" | "origin" | "tabId">,
  ) {
    if (port || state() || !(await chat().stopRecording(item))) return;
    await open({ manual: true, origin: item.origin, tabId: item.tabId });
  }
  function stop() {
    if (!port || stopping || state()?.type !== "live") return;
    stopping = true;
    setState({ type: "stopping" });
    send({ type: "stop" });
  }
  function close() {
    if (state()?.type === "live") send({ type: "discard" });
    finish(null);
  }
  const live = () => {
    const value = state();
    return value?.type === "live" ? value : null;
  };
  const panel = (): Panel | null => {
    const value = state();
    // Keep local inspection and export, but require reopening from history to share into another draft.
    if (value?.type === "result" && !original()) return { ...value, detached: true };
    return value?.type === "live" ? null : value;
  };
  return { panel, live, open, start, stop, close, review, takeOver };
}
