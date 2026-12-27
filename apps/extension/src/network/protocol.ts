import { type Browser, browser } from "wxt/browser";
import * as z from "zod/mini";
import { recordingFields } from "../recording/protocol";
import { maxEvidenceRows } from "../recording/share";
import { maxRows } from "../recording/timeline";
import { snapshotSchema, validOrigin } from "./snapshot";

export const PANEL = "sidesloth-network";
export const SOURCE = "sidesloth-devtools:";

export function from(
  sender: Browser.runtime.MessageSender | undefined,
  path: "/sidepanel.html" | "/devtools.html" | "/background.js",
) {
  return sender?.id === browser.runtime.id && sender.url === browser.runtime.getURL(path);
}

// Only non-authorizing correlation IDs go to runtime.sendMessage. No extension page listens onConnect.
const notice = z.strictObject({
  type: z.enum(["network-probe", "network-release", "network-expired"]),
  id: z.uuid(),
});
export function notify(type: z.infer<typeof notice>["type"], id: string) {
  void browser.runtime.sendMessage({ type, id }).catch(() => undefined);
}
export function onNotice(
  receive: (data: z.infer<typeof notice>, sender: Browser.runtime.MessageSender) => void,
) {
  const listen = (message: unknown, sender: Browser.runtime.MessageSender) => {
    const data = notice.safeParse(message).data;
    if (data) receive(data, sender);
  };
  browser.runtime.onMessage.addListener(listen);
  return () => browser.runtime.onMessage.removeListener(listen);
}

const id = z.string().check(z.minLength(1), z.maxLength(128));
const positive = z.int().check(z.positive());
const recipient = z.string().check(z.minLength(1), z.maxLength(8192));
const scope = { session: z.uuid(), windowId: positive };
export const commands = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("inspect"), ...scope, conversationId: z.nullable(id) }),
  z.strictObject({ type: z.literal("read"), ...scope }),
  z.strictObject({
    type: z.literal("freeze"),
    ...scope,
    generation: z.uuid(),
    recipient,
    fields: recordingFields,
    indices: z.array(z.int().check(z.nonnegative(), z.lt(maxRows))).check(
      z.minLength(1),
      z.maxLength(maxEvidenceRows),
      z.refine((list) => list.every((index, n) => index > (list[n - 1] ?? -1))),
    ),
  }),
]);
export type Command = z.infer<typeof commands>;
const consume = z.strictObject({
  type: z.literal("consume"),
  windowId: positive,
  token: z.uuid(),
  recipient,
  conversationId: id,
  newConversation: z.boolean(),
});
export const request = z.strictObject({
  panelId: id,
  documentId: id,
  command: z.union([commands, consume]),
});
export type Request = z.infer<typeof request>;
export const hello = z.strictObject({ tabId: positive, supported: z.boolean() });
const text = z.string().check(z.minLength(1), z.maxLength(8192));
const failure = z.enum([
  "offline",
  "unsupported",
  "permission",
  "changed",
  "unavailable",
  "failed",
]);
export type Failure = z.infer<typeof failure>;
const error = z.strictObject({ type: z.literal("error"), code: failure });
const snapshot = z.strictObject({
  type: z.literal("snapshot"),
  generation: z.uuid(),
  snapshot: snapshotSchema,
});
const frozen = z.strictObject({ type: z.literal("frozen"), token: z.uuid(), text });
export const sourceReply = z.discriminatedUnion("type", [
  error,
  snapshot,
  frozen,
  z.strictObject({ type: z.literal("inspected") }),
  z.strictObject({ type: z.literal("evidence"), text }),
]);
export type SourceReply = z.infer<typeof sourceReply>;
export const reply = z.discriminatedUnion("type", [
  error,
  snapshot,
  frozen,
  z.strictObject({
    type: z.literal("ready"),
    origin: z.string().check(z.refine(validOrigin)),
    tabId: positive,
    documentId: id,
  }),
  z.strictObject({ type: z.literal("expired") }),
]);
export type Reply = z.infer<typeof reply>;
