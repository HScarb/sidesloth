// Scales one image down and encodes it again. A 12-megapixel photo blocks a
// thread for over 100 ms, so this never runs on the panel's own.
import type { Crop } from "./prepare-file";

/** Larger images are scaled down by the providers anyway. */
const MAX_SIDE = 1568;
const PNG_BYTES = 1024 * 1024;

async function encode(source: Blob, crop?: Crop): Promise<Blob> {
  const image = await createImageBitmap(source);
  const part = crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const [x, y] = [part.x * image.width, part.y * image.height];
  const [width, height] = [part.width * image.width, part.height * image.height];
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const side = (length: number) => Math.max(1, Math.round(length * scale));
  const canvas = new OffscreenCanvas(side(width), side(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
  const png = await canvas.convertToBlob({ type: "image/png" });
  return png.size > PNG_BYTES ? canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 }) : png;
}

addEventListener("message", ({ data }: MessageEvent<{ source: Blob; crop?: Crop }>) => {
  // null: not an image the browser can open.
  void encode(data.source, data.crop).then(
    (blob) => postMessage(blob),
    () => postMessage(null),
  );
});
