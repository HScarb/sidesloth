// Files the reader attached. A message keeps only their descriptions; what is
// in them is loaded for one request, text as text and everything else as base64.
import type { UserContent } from "@sidesloth/llm";
import type { FilePart } from "ai";
import { estimateTokens, MAX_FILE_BYTES, MAX_FILE_TOKENS } from "./budget";
import type { Attachment, ChatMessage } from "./chat";
import { attribute, fence } from "./prompts";

/** An image or a PDF, sent inside the request as base64. */
const filePart = (mediaType: string, filename: string, data: string): FilePart => ({
  type: "file",
  mediaType,
  filename,
  // Untagged, the SDK would first try to read the string as a URL.
  data: { type: "data", data },
});

/** By id: null is no longer stored, and one that is missing was left out of this request. */
export type Files = ReadonlyMap<string, string | null>;

export const filesOf = (message: ChatMessage): Attachment[] =>
  message.parts.flatMap((part) => (part.type === "data-file" ? [part.data] : []));

/**
 * Loads the conversation's files, newest first, until the limits of one request.
 * Those this model is known not to read are left out, so that a conversation can
 * go on with it.
 */
export async function loadFiles(
  messages: readonly ChatMessage[],
  read: (file: Attachment) => Promise<string | null>,
  readable: (file: Attachment) => boolean = () => true,
): Promise<Files> {
  const files = new Map<string, string | null>();
  let bytes = 0;
  let tokens = 0;
  for (const file of messages.flatMap(filesOf).filter(readable).reverse()) {
    if (file.kind !== "text") bytes += file.bytes;
    if (bytes > MAX_FILE_BYTES) break;
    const content = await read(file);
    if (file.kind === "text") tokens += estimateTokens(content ?? "");
    if (tokens > MAX_FILE_TOKENS) break;
    files.set(file.id, content);
  }
  return files;
}

/** A message with its files between what comes before and after them. */
export function withFiles(
  before: string,
  attachments: readonly Attachment[],
  files: Files,
  after: string,
): UserContent {
  const parts: Exclude<UserContent, string> = [];
  let text = before;
  for (const [index, file] of attachments.entries()) {
    const content = files.get(file.id);
    const tag = `<file n=${index + 1} name=${attribute(file.name, 256)}`;
    if (typeof content !== "string") {
      text += `${tag} ${content === null ? "deleted" : "omitted"} />\n`;
    } else if (file.kind === "text") {
      const part = file.kept ? ` part="first ${file.kept}%"` : "";
      text += `${tag}${part}>\n${fence(content)}\n</file>\n`;
    } else {
      parts.push(
        { type: "text", text: `${text}${tag} />` },
        filePart(file.mediaType, file.name, content),
      );
      text = "";
    }
  }
  text += after;
  return parts.length ? [...parts, { type: "text", text }] : text;
}
