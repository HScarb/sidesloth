import { expect, test } from "vitest";
import { fnv1a64 } from "./hash";

// Reference FNV-1a 64 with BigInt over the same byte sequence.
function reference(parts: readonly string[]) {
  let hash = 0xcbf29ce484222325n;
  const step = (byte: number) => {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  };
  parts.forEach((part, index) => {
    if (index > 0) step(0);
    for (let i = 0; i < part.length; i++) {
      const unit = part.charCodeAt(i);
      step(unit & 0xff);
      step(unit >>> 8);
    }
  });
  return hash.toString(16).padStart(16, "0");
}

test("matches the 64-bit FNV-1a reference, including CJK and part boundaries", () => {
  for (const parts of [
    [],
    [""],
    ["a"],
    ["https://a.test/", "正文第一块", "second"],
    ["ab", "c"],
    ["a", "bc"],
  ]) {
    expect(fnv1a64(parts)).toBe(reference(parts));
  }
  expect(fnv1a64(["ab", "c"])).not.toBe(fnv1a64(["a", "bc"]));
});
