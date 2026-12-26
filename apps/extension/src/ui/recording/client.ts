import { createSignal, onSettled } from "solid-js";
import { type Browser, browser } from "wxt/browser";
import { type Command, RECORDING_PORT, type Update } from "../../recording/protocol";
import type { Field } from "../../recording/timeline";

type Selection = { origin: string; fields: Field[] };
export type Result = Extract<Update, { type: "result" }> & Selection;
export type Panel =
  | Extract<Update, { type: "grant" | "ready" | "error" | "preparing" }>
  | { type: "inspecting" | "asking" | "stopping" }
  | Result;
type State = Panel | { type: "live"; count: number; origin: string };

/** A port is one offer, never reused or reattached when the chat changes. */
export function createRecording() {
  const [state, setState] = createSignal<State | null>(null);
  let port: Browser.runtime.Port | undefined;
  let disconnect: (() => void) | undefined;
  let selection: Selection | undefined;
  let stopping = false;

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
  function send(command: Command) {
    try {
      port?.postMessage(command);
    } catch {
      interrupted();
    }
  }

  async function open() {
    if (port || state()) return;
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
      if ((update.type === "ready" || update.type === "grant") && !selection)
        return setState(update);
      if (!selection) return;
      if (update.type === "result") return finish({ ...update, ...selection });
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
      const { id } = await browser.windows.getCurrent();
      if (port !== current) return;
      if (id === undefined) return finish({ type: "error", reason: "unavailable" });
      send({ type: "inspect", windowId: id });
    } catch {
      if (port === current) interrupted();
    }
  }

  async function start(fields: Field[], reload: boolean) {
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
    // Solid commits later; take the offer synchronously before requesting permission.
    selection = { origin: offer.origin, fields };
    if (offer.type === "ready")
      return send({ type: "start", fields, reload: offer.reloadAllowed && reload });
    setState({ type: "asking" });
    let allowed = false;
    try {
      allowed = await browser.permissions.request({ permissions: ["webRequest"] });
    } catch {
      // A dismissed or failed prompt is not a grant.
    }
    if (port !== current) return;
    finish({ type: "error", reason: allowed ? "restart" : "permission" });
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
  const panel = () => {
    const value = state();
    return value?.type === "live" ? null : value;
  };
  return { panel, live, open, start, stop, close };
}
