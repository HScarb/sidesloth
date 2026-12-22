import { MAX_FILE_BYTES } from "@sidesloth/core/budget";
import { beforeEach, expect, test, vi } from "vitest";
import { createFiles } from "./files";
import { type FileProblem, type Prepared, prepareFile, type Room } from "./prepare-file";
import type { ChatState } from "./types";

let shown: Partial<ChatState>;
let files: ReturnType<typeof createFiles>;
beforeEach(() => {
  shown = {};
  files = createFiles((fields) => Object.assign(shown, fields));
});

const image = (bytes: number): Prepared => ({
  file: { kind: "image", name: "a.png", mediaType: "image/png", bytes },
  blob: new Blob(["x"]),
  tokens: 0,
});
const source = (name: string, result: Prepared | FileProblem) => ({
  name,
  prepare: async (_room: Room) => result,
});
const text = (content: string | Uint8Array<ArrayBuffer>, name = "a.csv") =>
  new File([content], name);
const room = { bytes: MAX_FILE_BYTES, tokens: 24_000 };

test("a refused file does not keep the others out; a sixth is refused with the reason", async () => {
  await files.add([
    source("1", image(1)),
    source("bad", "type"),
    ...["2", "3", "4", "5", "6", "7"].map((name) => source(name, image(1))),
  ]);
  expect(shown.files).toHaveLength(5);
  expect(shown.fileNotes).toEqual([
    { name: "bad", problem: "type" },
    { name: "6", problem: "count" },
  ]);
  expect(shown.addingFiles).toBe(false);
  files.remove([shown.files?.[0]?.id ?? ""]);
  expect(shown).toMatchObject({ files: { length: 4 }, fileNotes: [] });
});

test("two batches added at once each see the room the other has taken", async () => {
  const seen: number[] = [];
  const add = () =>
    files.add([
      {
        name: "a",
        prepare: async (left) => {
          seen.push(left.bytes);
          return image(1000);
        },
      },
    ]);
  await Promise.all([add(), add()]);
  expect(seen).toEqual([MAX_FILE_BYTES, MAX_FILE_BYTES - 1000]);
});

test("a file still being prepared when the conversation changes never lands in the next one", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  await files.add([source("old", image(1))]);
  const late = Promise.withResolvers<Prepared>();
  const adding = files.add([{ name: "late", prepare: () => late.promise }]);
  await Promise.resolve();
  files.clear();
  expect(revoke).toHaveBeenCalledOnce();
  late.resolve(image(1));
  await adding;
  expect(shown).toMatchObject({ files: [], addingFiles: false, fileNotes: [] });
});

test("text is read as UTF-8, then as GB18030; bytes that are not text are refused", async () => {
  const utf8 = await prepareFile(text("名称,价格"), room);
  expect(utf8).toMatchObject({ file: { kind: "text", mediaType: "text/plain" } });
  expect(utf8).not.toHaveProperty("file.kept");
  // 价格 in GB18030.
  const excel = await prepareFile(text(new Uint8Array([0xbc, 0xdb, 0xb8, 0xf1])), room);
  expect(typeof excel === "object" && (await excel.blob.text())).toBe("价格");
  expect(await prepareFile(text(new Uint8Array([80, 75, 3, 4, 0, 0])), room)).toBe("type");
  expect(await prepareFile(text("  \n"), room)).toBe("empty");
  expect(await prepareFile(text("abc"), { ...room, tokens: 0 })).toBe("text-full");
});

test("a long text keeps its start and says how much of it that is", async () => {
  const long = await prepareFile(text("a".repeat(384_000)), room);
  expect(long).toMatchObject({ file: { bytes: 384_000, kept: 25 }, tokens: 24_000 });
  const chinese = await prepareFile(text("字".repeat(200_000)), room);
  expect(chinese).toMatchObject({ file: { kept: 12 }, tokens: 24_000 });
});

test("a PDF needs its header and room for all of it", async () => {
  const pdf = (content: string) => new File([content], "a.pdf", { type: "application/pdf" });
  expect(await prepareFile(pdf("%PDF-1.7 …"), room)).toMatchObject({ file: { kind: "pdf" } });
  expect(await prepareFile(pdf("<html>"), room)).toBe("unreadable");
  expect(await prepareFile(pdf("%PDF-1.7 …"), { ...room, bytes: 5 })).toBe("size");
});
