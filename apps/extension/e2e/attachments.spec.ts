import { expect, type Page } from "@playwright/test";
import { test } from "./provider";

type Part = {
  type: string;
  text?: string;
  image_url?: { url: string };
  file?: { file_data: string };
};

/** A PNG with a red left half and a transparent right half. */
const png = (page: Page, width: number, height: number) =>
  page.evaluate(
    async ([width, height]) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas");
      context.fillStyle = "#f00";
      context.fillRect(0, 0, width / 2, height);
      return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())];
    },
    [width, height] as const,
  );

/** Size and colors of an image as the model would see it. */
const look = (page: Page, url: string) =>
  page.evaluate(async (url) => {
    const image = await createImageBitmap(await (await fetch(url)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
    if (!context) throw new Error("No canvas");
    context.drawImage(image, 0, 0);
    const at = (x: number) => [...context.getImageData(x, 5, 1, 1).data];
    return { size: [image.width, image.height], left: at(5), right: at(image.width - 5) };
  }, url);

const lastParts = (body: string) => {
  const { messages } = JSON.parse(body) as { messages: { role: string; content: Part[] }[] };
  return messages.filter(({ role }) => role === "user");
};

async function ask(panel: Page, text: string) {
  // The panel is in a tab of its own here, which is not a page it can read.
  await panel.locator("[data-detach]").click();
  await panel.locator("textarea").fill(text);
  await panel.locator("[data-send]").click();
}

test("uploaded files reach the model in order, stay in the chat and go along with a follow-up", async ({
  panelTab: panel,
  provider,
}) => {
  await panel.locator("[data-add]").click();
  const choosing = panel.waitForEvent("filechooser");
  await panel.locator("[data-action=files]").click();
  await (await choosing).setFiles([
    { name: "chart.png", mimeType: "image/png", buffer: Buffer.from(await png(panel, 3136, 1000)) },
    { name: "价格.csv", mimeType: "text/csv", buffer: Buffer.from("型号,价格\nA,</file>799") },
    { name: "paper.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 test") },
    { name: "app.zip", mimeType: "application/zip", buffer: Buffer.from([80, 75, 3, 4, 0]) },
  ]);
  await expect(panel.locator("[data-file]")).toHaveCount(3);
  await expect(panel.locator("[data-file-note=type]")).toContainText("app.zip");
  await ask(panel, "What do they show?");

  const call = await provider.next();
  const [message] = lastParts(call.body);
  const kinds = message?.content.map(({ type }) => type);
  expect(kinds).toEqual(["text", "image_url", "text", "file", "text"]);
  const { size, left, right } = await look(panel, message?.content[1]?.image_url?.url ?? "");
  expect(size).toEqual([1568, 500]);
  expect([left, right]).toEqual([
    [255, 0, 0, 255],
    [255, 255, 255, 255],
  ]);
  expect(message?.content[2]?.text).toContain(
    'name="价格.csv">\n型号,价格\nA,< /file>799\n</file>',
  );
  expect(message?.content[3]?.file?.file_data).toBe(
    `data:application/pdf;base64,${Buffer.from("%PDF-1.7 test").toString("base64")}`,
  );
  expect(message?.content[4]?.text).toBe("What do they show?");
  call.finish("Prices.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(1);
  await expect(panel.locator("[data-file]")).toHaveCount(0);

  await panel.reload();
  await expect(panel.locator("[data-sent-file]")).toHaveCount(3);
  await panel.locator("[data-sent-file=image] [data-view]").click();
  const large = panel.locator("[data-image-view] img");
  await expect.poll(() => large.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1568);
  await panel.keyboard.press("Escape");
  await expect(large).toHaveCount(0);

  await ask(panel, "And in short?");
  const next = await provider.next();
  expect(lastParts(next.body)[0]?.content).toEqual(message?.content);
  next.finish("Cheap.");
  await expect(panel.locator("[data-message=done]")).toHaveCount(2);
});

test("dropped and pasted files are added; a dropped file never replaces the panel", async ({
  panelTab: panel,
  provider,
}) => {
  const url = panel.url();
  const bytes = await png(panel, 100, 40);
  await panel.evaluate((bytes) => {
    const carry = (file: File) => {
      const data = new DataTransfer();
      data.items.add(file);
      return data;
    };
    const image = new File([new Uint8Array(bytes)], "image.png", { type: "image/png" });
    const options = { bubbles: true, cancelable: true };
    for (const type of ["dragenter", "dragover", "drop"])
      document.body.dispatchEvent(
        new DragEvent(type, { ...options, dataTransfer: carry(new File(["note"], "a.txt")) }),
      );
    document
      .querySelector("textarea")
      ?.dispatchEvent(new ClipboardEvent("paste", { ...options, clipboardData: carry(image) }));
  }, bytes);
  await expect(panel.locator("[data-file=text]")).toHaveCount(1);
  await expect(panel.locator("[data-file=image] img")).toBeVisible();
  expect(panel.url()).toBe(url);
  expect(provider.calls).toHaveLength(0);
});
