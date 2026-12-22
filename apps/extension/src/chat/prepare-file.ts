// Turns what the reader picked into what is stored and sent. Loaded with the
// first attachment, so the panel's start does not pay for it.
import type { Attachment } from "@sidesloth/core";
import { cutToTokens, estimateTokens } from "@sidesloth/core/budget";

export type FileProblem = "type" | "size" | "text-full" | "empty" | "unreadable";
export type Prepared = { file: Omit<Attachment, "id">; blob: Blob; tokens: number };
/** What the message still has room for. */
export type Room = { bytes: number; tokens: number };
/** Shares of the image, from 0 to 1. */
export type Crop = { x: number; y: number; width: number; height: number };

/** Enough for 24,000 tokens in any script: at most 12 bytes make one. */
const TEXT_BYTES = 300 * 1024;

const nameOf = (name: string) => name.trim().slice(0, 255) || "file";

/** A worker for one image: nothing is left running between attachments. */
async function encode(source: Blob, crop?: Crop): Promise<Blob> {
  const worker = new Worker(new URL("./image-worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Blob | null>) =>
        data ? resolve(data) : reject(new Error("Not an image"));
      worker.onerror = () => reject(new Error("The image worker failed"));
      worker.postMessage({ source, crop });
    });
  } finally {
    worker.terminate();
  }
}

/** Always encoded again, which leaves out where and when a photo was taken. */
export async function prepareImage(
  source: Blob,
  name: string,
  room: Room,
  crop?: Crop,
): Promise<Prepared | FileProblem> {
  const blob = await encode(source, crop);
  if (blob.size > room.bytes) return "size";
  const file = {
    kind: "image",
    name: nameOf(name),
    mediaType: blob.type,
    bytes: blob.size,
  } as const;
  return { file, blob, tokens: 0 };
}

/** null when the bytes are not text. */
function decode(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  // GB18030 is what Excel writes for a Chinese CSV. stream: the end may be cut mid-character.
  for (const encoding of ["utf-8", "gb18030"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: true });
    } catch {}
  }
  return null;
}

async function prepareText(source: File, room: number): Promise<Prepared | FileProblem> {
  const start = source.slice(0, TEXT_BYTES);
  const text = decode(new Uint8Array(await start.arrayBuffer()));
  if (text === null) return "type";
  if (!text.trim()) return "empty";
  if (room < 1) return "text-full";
  const kept = cutToTokens(text, room).replace(/[\uD800-\uDBFF]$/, "");
  const share = (kept.length / text.length) * (start.size / source.size);
  const file: Prepared["file"] = {
    kind: "text",
    name: nameOf(source.name),
    mediaType: "text/plain",
    bytes: source.size,
    ...(share < 1 && { kept: Math.min(99, Math.max(1, Math.floor(share * 100))) }),
  };
  return { file, blob: new Blob([kept]), tokens: estimateTokens(kept) };
}

export async function prepareFile(source: File, room: Room): Promise<Prepared | FileProblem> {
  if (!source.size) return "empty";
  if (/^image\/(png|jpeg|webp|gif)$/.test(source.type))
    return prepareImage(source, source.name, room);
  if (source.type === "application/pdf" || /\.pdf$/i.test(source.name)) {
    if (!(await source.slice(0, 1024).text()).includes("%PDF-")) return "unreadable";
    if (source.size > room.bytes) return "size";
    const mediaType = "application/pdf";
    const file = { kind: "pdf", name: nameOf(source.name), mediaType, bytes: source.size } as const;
    return { file, blob: source, tokens: 0 };
  }
  return prepareText(source, room.tokens);
}
