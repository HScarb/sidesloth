import { type Browser, browser } from "wxt/browser";
import * as z from "zod/mini";
import { withDeadline } from "../platform/page-access";
import type { Recording } from "./archive";
import { type Capture, createCapture } from "./capture";
import type { Command, Failure, StopReason, Update } from "./protocol";
import { pendingGrant, type Target, target } from "./target";
import { detailed } from "./timeline";

const commands = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("inspect"),
    windowId: z.int().check(z.positive()),
    conversationId: z.optional(z.string().check(z.regex(/^[\w-]{1,128}$/))),
  }),
  z.strictObject({
    type: z.literal("start"),
    reload: z.boolean(),
    fields: z.array(z.enum(detailed)).check(z.maxLength(detailed.length)),
  }),
  z.strictObject({ type: z.literal("stop") }),
  z.strictObject({ type: z.literal("discard") }),
]);

export function onRecordingGrant(change: Browser.permissions.Permissions) {
  if (change.permissions?.includes("webRequest")) {
    void browser.storage.session.set({ [pendingGrant]: true });
  }
}

const offers = new Map<string, Target>();
const manual = new Set<() => void>();

/** Manual and Agent starts compete for the same single-use, port-bound offer. */
export function consumeOffer(token: string): Target | undefined {
  const page = offers.get(token);
  offers.delete(token);
  return page;
}

export function discardManual() {
  for (const discard of manual) discard();
}

export function serveRecording(
  port: Browser.runtime.Port,
  save?: (record: Recording) => Promise<void>,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let inspected = false;
  let conversationId: string | undefined;
  let token: string | undefined;
  let capture: Capture | undefined;
  let live = false;
  let closed = false;

  function post(update: Update) {
    try {
      port.postMessage(update);
    } catch {
      close();
    }
  }
  function close(update?: Update) {
    if (closed) return;
    closed = true;
    if (token) offers.delete(token);
    manual.delete(discard);
    capture?.stop();
    lifetime.abort();
    port.onMessage.removeListener(receive);
    port.onDisconnect.removeListener(discard);
    if (update) post(update);
    port.disconnect();
  }
  const discard = () => close();
  const fail = (reason: Failure) => close({ type: "error", reason });

  async function stop(reason: StopReason) {
    if (signal.aborted) return;
    if (!capture || !live) return fail(reason === "revoked" ? "permission" : "changed");
    const rows = capture.stop();
    lifetime.abort(); // Release the claim and ignore duplicate commands before awaiting storage.
    const result = { type: "result", rows, reason } as const;
    if (save && (reason === "stopped" || reason === "limit" || reason === "timeout")) {
      const id = crypto.randomUUID();
      try {
        await save({
          id,
          origin: capture.page.origin,
          fields: capture.fields,
          reason,
          rows,
          createdAt: Date.now(),
          ...(conversationId && { conversationId }),
        });
      } catch {
        return close({ ...result, saveFailed: true });
      }
      return close({ ...result, savedId: id });
    }
    close(result);
  }

  function receive(message: unknown) {
    if (signal.aborted) return;
    const command: Command | undefined = commands.safeParse(message).data;
    if (!command) return fail("unavailable");
    if (command.type === "discard") return discard();
    if (command.type === "stop") return void stop("stopped");
    if (command.type === "inspect" && !inspected) {
      inspected = true;
      conversationId = command.conversationId;
      void withDeadline(
        (deadline) =>
          Promise.all([
            target(command.windowId, deadline),
            browser.permissions.contains({ permissions: ["webRequest"] }),
            browser.storage.session.get(pendingGrant),
          ]),
        signal,
      )
        .then(([page, granted, session]) => {
          if (signal.aborted) return;
          if (typeof page === "string") return fail(page);
          if (!granted) return post({ type: "grant", origin: page.origin });
          if (session[pendingGrant]) return fail("restart");
          token = crypto.randomUUID();
          offers.set(token, page);
          const { origin, reloadAllowed, tabId, documentId } = page;
          post({ type: "ready", token, origin, reloadAllowed, tabId, documentId });
        })
        .catch(() => fail("unavailable"));
      return;
    }
    if (command.type !== "start" || !token) return fail("unavailable");
    if (capture) return;
    const page = consumeOffer(token);
    if (!page) return fail("unavailable");
    capture = createCapture(
      page,
      command.fields,
      command.reload,
      (reason) => void stop(reason),
      (count) => post({ type: "live", count }),
    );
    post({ type: "preparing" });
    void capture.start(signal).then((ready) => {
      if (signal.aborted || !capture) return;
      if (!ready) return fail(capture.failure);
      live = true;
      post({ type: "live", count: 0 });
    });
  }
  manual.add(discard);
  port.onDisconnect.addListener(discard);
  port.onMessage.addListener(receive);
}
