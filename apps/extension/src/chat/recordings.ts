import type { Mode } from "@sidesloth/core";
import { resolveTarget } from "@sidesloth/llm/settings";
import { createEffect } from "solid-js";
import { site } from "../platform/page-access";
import type { CaptureRequest, Share } from "../platform/protocol";
import { recipient } from "../recording/share";
import type { ChatDeps, RecordingDraft } from "./types";

type Draft =
  | { id: string; share?: Share }
  | {
      origin: string;
      tabId: number;
      capture: CaptureRequest;
      release: () => void;
      expired?: boolean;
    };

/** Only the local reference belongs in history. Offers and send consent live in this draft. */
export function createRecordingDraft(
  deps: ChatDeps,
  show: (draft?: RecordingDraft) => void,
  include: (page: boolean) => void,
  mode: () => Mode,
  busy: () => boolean,
) {
  let draft: Draft | undefined;
  function recordingRecipient() {
    const read = deps.models();
    const target = read.status === "ok" && resolveTarget(read.settings, read.choice);
    return target
      ? { recipient: recipient(target), label: `${target.provider.name} / ${target.model.id}` }
      : null;
  }
  function clear() {
    if (!draft) return;
    if ("capture" in draft) draft.release();
    draft = undefined;
    show();
  }
  function attachRecording(id: string) {
    clear();
    draft = { id };
    include(false);
    show({ id });
  }
  function shareRecording(share: Share, preview: string) {
    const target = recordingRecipient();
    if (
      busy() ||
      !target ||
      target.recipient !== share.recipient ||
      !share.indices.length ||
      !preview
    )
      return false;
    clear();
    draft = { id: share.id, share: { ...share, indices: [...share.indices] } };
    include(false);
    // Keep the bounded preview in the UI only, never in the share sent to the worker.
    show({ id: share.id, label: target.label, indices: draft.share?.indices, preview });
    return true;
  }
  function matches(tabId: number, origin: string) {
    const tab = deps.page.current();
    return tab?.tabId === tabId && !!tab.url && site(tab.url) === origin;
  }
  function configureRecording(
    capture: CaptureRequest,
    tabId: number,
    origin: string,
    release: () => void,
  ) {
    const target = recordingRecipient();
    if (
      busy() ||
      mode() !== "agent" ||
      !target ||
      target.recipient !== capture.recipient ||
      !matches(tabId, origin)
    )
      return false;
    clear();
    draft = { origin, tabId, capture, release };
    include(true);
    show({ origin, tabId, fields: capture.fields, reload: capture.reload, label: target.label });
    return true;
  }
  function invalidate(token?: string) {
    if (!draft || (token !== undefined && (!("capture" in draft) || draft.capture.token !== token)))
      return;
    if ("id" in draft) return attachRecording(draft.id);
    const { origin, tabId, capture } = draft;
    draft.release();
    draft = { ...draft, expired: true, release: () => {} };
    show({ origin, tabId, fields: capture.fields, reload: capture.reload });
  }
  createEffect(
    () => recordingRecipient()?.recipient,
    (current) => {
      const to = draft && ("id" in draft ? draft.share : draft.capture)?.recipient;
      if (to && current !== to) invalidate();
    },
  );
  function valid(sent: Draft | undefined, selected: Mode, attached: boolean) {
    if (draft !== sent) return false;
    if (!sent) return true;
    const to = recordingRecipient()?.recipient;
    if ("id" in sent) return !!sent.share && sent.share.recipient === to;
    return (
      !sent.expired &&
      selected === "agent" &&
      attached &&
      matches(sent.tabId, sent.origin) &&
      sent.capture.recipient === to
    );
  }
  return {
    recordingRecipient,
    attachRecording,
    shareRecording,
    configureRecording,
    current: () => draft,
    valid,
    clear,
    invalidate,
  };
}
