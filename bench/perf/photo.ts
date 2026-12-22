// Adding a 12-megapixel photo must not freeze the panel: it is scaled down in a worker.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Launched } from "../lib/launch.ts";
import { collected, longTasks, median, observe, round } from "../lib/metrics.ts";

const TIMES = 5;

export async function photo(x: Launched) {
  const page = await x.context.newPage();
  await page.goto(x.panelUrl);
  const bytes = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(4000, 3000);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    const image = context.createImageData(4000, 3000);
    for (let i = 0; i < image.data.length; i += 4) {
      const [column, row] = [(i / 4) % 4000, Math.floor(i / 16000)];
      image.data.set([column / 16, row / 12, (column * row) % 61, 255], i);
    }
    context.putImageData(image, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  await page.close();
  // From a file: handing the bytes to the page would itself be a long task.
  const folder = mkdtempSync(join(tmpdir(), "sidesloth-photo-"));
  try {
    const file = join(folder, "photo.jpg");
    writeFileSync(file, Buffer.from(bytes));
    const times: number[] = [];
    let tasks = 0;
    for (let i = 0; i < TIMES; i++) {
      const panel = await x.context.newPage();
      await panel.goto(x.panelUrl);
      await observe(panel);
      await panel.waitForTimeout(300);
      const since = await panel.evaluate(() => performance.now());
      await panel.locator("input[type=file]").setInputFiles(file);
      await panel.locator("[data-file=image] img").waitFor();
      times.push(await panel.evaluate((since) => performance.now() - since, since));
      await panel.waitForTimeout(100);
      tasks += longTasks((await collected(panel)).tasks, since).length;
      await panel.close();
    }
    return { photoMB: round(bytes.length / 1e6), medianMs: round(median(times)), longTasks: tasks };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
