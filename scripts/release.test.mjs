import { describe, expect, it } from "vitest";
import { nextVersion, requireGreen, verifyChecksum } from "./release.mjs";

describe("release", () => {
  it("keeps the first version at 1.0.0", () => {
    expect(nextVersion("1.0.0", undefined)).toBe("1.0.0");
    expect(() => nextVersion("1.0.0", undefined, "1.0.1")).toThrow();
    expect(() => nextVersion("0.0.1", undefined)).toThrow();
  });

  it("increments from the last release, not an unpublished bump", () => {
    const next = (target) => nextVersion("1.2.3", "v1.2.3", target);
    expect(next()).toBe("1.2.4");
    expect(next("minor")).toBe("1.3.0");
    expect(next("major")).toBe("2.0.0");
    expect(next("2.1.4")).toBe("2.1.4");
    for (const invalid of ["1.2.3", "1.1.9", "1.02.4", "2.0.0-beta", "65536.0.0"]) {
      expect(() => next(invalid)).toThrow();
    }
    expect(() => nextVersion("1.2.4", "v1.2.3")).toThrow();
    expect(() => nextVersion("1.2.65535", "v1.2.65535")).toThrow();
  });

  it("requires a successful main CI run for this exact SHA", () => {
    const green = { headSha: "abc", status: "completed", conclusion: "success" };
    expect(() => requireGreen(green, "abc")).not.toThrow();
    expect(() => requireGreen(green, "def")).toThrow();
    expect(() => requireGreen(undefined, "abc")).toThrow();
    for (const conclusion of ["cancelled", "skipped", "failure", null]) {
      expect(() => requireGreen({ ...green, conclusion }, "abc")).toThrow();
    }
  });

  it("binds the checksum to both the archive name and bytes", () => {
    const sums = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  a.zip\n";
    expect(() => verifyChecksum("a.zip", "abc", sums)).not.toThrow();
    expect(() => verifyChecksum("a.zip", "abc", sums.replace("  ", " *"))).not.toThrow();
    expect(() => verifyChecksum("b.zip", "abc", sums)).toThrow();
    expect(() => verifyChecksum("a.zip", "changed", sums)).toThrow();
  });
});
