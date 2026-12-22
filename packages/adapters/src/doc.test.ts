import { expect, test } from "vitest";
import { toVideoDoc } from "./doc";
import { matchVideo, videoKey } from "./match";

const cues = (count: number, text = "word") =>
  Array.from({ length: count }, (_, i) => ({ start: i * 5, end: i * 5 + 5, text: `${text}${i}` }));

test("cues become passages of about 45 seconds that cover everything in order", () => {
  const doc = toVideoDoc({ title: "T", lang: "en", cues: cues(30) }, "https://video.test/");
  expect(doc.chunks.map((chunk) => chunk.time)).toEqual([
    { start: 0, end: 45 },
    { start: 45, end: 90 },
    { start: 90, end: 135 },
    { start: 135, end: 150 },
  ]);
  expect(doc.chunks.map((chunk) => chunk.text).join(" ")).toBe(
    cues(30)
      .map((c) => c.text)
      .join(" "),
  );
  expect(doc).toMatchObject({ title: "T", truncated: false });
  const other = toVideoDoc({ title: "T", lang: "en", cues: cues(29) }, "https://video.test/");
  expect(other.snapshotId).not.toBe(doc.snapshotId);
});

test("very long captions are cut and say so", () => {
  const doc = toVideoDoc(
    { title: "T", lang: null, cues: cues(400, "x".repeat(1000)) },
    "https://v.test/",
  );
  expect(doc.truncated).toBe(true);
  expect(doc.chars).toBeLessThanOrEqual(200_000);
});

test("only video pages match, and parts are told apart", () => {
  const key = (url: string) => {
    const video = matchVideo(url);
    return video && videoKey(video);
  };
  expect(key("https://www.youtube.com/watch?v=abcdefghijk&t=30s")).toBe("youtube:abcdefghijk:1");
  expect(key("https://www.bilibili.com/video/BV1234567890/?p=3&spm=x")).toBe(
    "bilibili:BV1234567890:3",
  );
  expect(key("https://www.bilibili.com/video/av170001")).toBe("bilibili:av170001:1");
  for (const url of [
    "https://www.youtube.com/",
    "https://www.youtube.com/shorts/abcdefghijk",
    "https://www.youtube.com.evil.test/watch?v=abcdefghijk",
    "https://www.bilibili.com/bangumi/play/ep1",
    "http://www.youtube.com/watch?v=abcdefghijk",
    "not a url",
  ])
    expect(key(url)).toBeNull();
});
