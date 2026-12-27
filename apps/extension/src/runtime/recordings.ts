import type { ChatMessage, ChatPart } from "@sidesloth/core";
import type { ChatStore } from "../platform/chat-store";
import { withDeadline } from "../platform/page-access";
import type { CaptureRequest } from "../platform/protocol";
import { createCapture } from "../recording/capture";
import type { StopReason } from "../recording/protocol";
import { consumeOffer } from "../recording/serve";
import { increments } from "../recording/share";
import { target } from "../recording/target";

/** The permission itself lives only in this worker, across approval waits but never restarts. */
export function sessionFor(
  user: ChatMessage,
  request: CaptureRequest,
  answerId: string,
  interrupt: (reason: StopReason) => void,
  onNavigation: () => void,
  previous?: Session,
): Session | undefined {
  const page = consumeOffer(request.token);
  const ref = user.parts.find((part) => part.type === "data-page")?.data;
  if (
    !page ||
    !("windowId" in user.metadata) ||
    user.metadata.mode !== "agent" ||
    user.metadata.windowId !== page.windowId ||
    ref?.tabId !== page.tabId
  )
    return;
  if (previous) {
    const bound = previous.capture.page;
    if (
      request.reload ||
      !previous.paused ||
      previous.capture.switching ||
      page.documentId !== bound.documentId ||
      page.origin !== bound.origin ||
      !previous.capture.upgrade(request.fields)
    )
      return;
    return previous;
  }
  if (page.url !== ref.url || (request.reload && !page.reloadAllowed)) return;
  const capture = createCapture(
    page,
    request.fields,
    request.reload,
    interrupt,
    undefined,
    onNavigation,
  );
  const next = increments();
  return {
    capture,
    answerId,
    runId: "",
    recordingId: crypto.randomUUID(),
    recipient: request.recipient,
    paused: false,
    started: false,
    reason: "stopped",
    evidence: () => next(capture.rows),
  };
}

export type Session = {
  capture: ReturnType<typeof createCapture>;
  answerId: string;
  runId: string;
  recordingId: string;
  recipient: string;
  paused: boolean;
  started: boolean;
  reason: StopReason;
  evidence(): string | undefined;
};

export function status(id: string, { capture, answerId, runId, paused }: Session) {
  const { origin, tabId } = capture.page;
  const { fields, switching } = capture;
  return { id, answerId, runId, paused, origin, tabId, fields, switching };
}

/** The checkpoint is written before dispatch. No labels, values or wall-clock correlation. */
export function actionNumber(parts: ChatPart[]) {
  let count = 0;
  for (const part of parts) {
    if (part.type !== "data-act") continue;
    count += part.data.steps.length;
    if (part.data.started) return count + 1;
  }
}

export async function verifyAction(session: Session, signal: AbortSignal, tabId?: number) {
  const { capture } = session;
  const ready = await capture.ready();
  signal.throwIfAborted();
  const page = capture.page;
  const current =
    ready && !capture.switching && !session.paused
      ? await withDeadline((deadline) => target(page.windowId, deadline, page, "resume"), signal)
      : "changed";
  signal.throwIfAborted();
  // Once verification starts, never retry the pending action against a later binding.
  if (
    typeof current === "string" ||
    current.documentId !== page.documentId ||
    capture.page !== page ||
    capture.switching ||
    session.paused
  ) {
    session.reason = current === "permission" ? "revoked" : "changed";
    throw Error("Recording target changed");
  }
  if (tabId !== page.tabId) capture.step(undefined);
}

export async function archive(store: ChatStore, id: string, session: Session) {
  const { capture, recordingId, reason } = session;
  const rows = capture.stop();
  if (session.started)
    await store.saveRecording({
      id: recordingId,
      fields: capture.fields,
      rows,
      createdAt: Date.now(),
      reason,
      conversationId: id,
      origin: capture.origin,
    });
}
