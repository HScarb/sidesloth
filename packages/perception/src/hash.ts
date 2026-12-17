// FNV-1a 64 over UTF-16 code units (low byte, then high byte), kept in four
// 16-bit limbs so it runs on plain numbers: BigInt is several times slower on
// long pages, and crypto.subtle is missing on http: pages.
export function fnv1a64(parts: readonly string[]): string {
  let h0 = 0x2325;
  let h1 = 0x8422;
  let h2 = 0x9ce4;
  let h3 = 0xcbf2;
  const step = (byte: number) => {
    h0 ^= byte;
    // h * 0x100000001b3 = h * 0x1b3 + (h << 40), modulo 2^64.
    let t0 = h0 * 0x1b3;
    let t1 = h1 * 0x1b3;
    let t2 = h2 * 0x1b3 + (h0 << 8);
    let t3 = h3 * 0x1b3 + (h1 << 8);
    t1 += t0 >>> 16;
    t0 &= 0xffff;
    t2 += t1 >>> 16;
    t1 &= 0xffff;
    t3 += t2 >>> 16;
    t2 &= 0xffff;
    h0 = t0;
    h1 = t1;
    h2 = t2;
    h3 = t3 & 0xffff;
  };
  for (let index = 0; index < parts.length; index++) {
    if (index > 0) step(0);
    const part = parts[index] ?? "";
    for (let i = 0; i < part.length; i++) {
      const unit = part.charCodeAt(i);
      step(unit & 0xff);
      step(unit >>> 8);
    }
  }
  return [h3, h2, h1, h0].map((limb) => limb.toString(16).padStart(4, "0")).join("");
}
