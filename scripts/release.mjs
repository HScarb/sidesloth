import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const manifest = "apps/extension/package.json";
const versionPattern = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;

function parts(version) {
  const numbers = version.split(".").map(Number);
  if (!versionPattern.test(version) || numbers.some((n) => n > 65535)) {
    throw new Error(`Invalid extension version: ${version}`);
  }
  return numbers;
}

export function nextVersion(current, last, target = "patch") {
  if (!last) {
    if (current !== "1.0.0" || !["patch", "1.0.0"].includes(target)) {
      throw new Error("First release must be 1.0.0");
    }
    return current;
  }
  if (`v${current}` !== last)
    throw new Error(`Resolve unpublished version ${current} before bumping`);
  const [major, minor, patch] = parts(current);
  const bumps = new Map([
    ["patch", `${major}.${minor}.${patch + 1}`],
    ["minor", `${major}.${minor + 1}.0`],
    ["major", `${major + 1}.0.0`],
  ]);
  const version = bumps.get(target) ?? target;
  const before = parts(current);
  const diff = parts(version)
    .map((n, i) => n - before[i])
    .find(Boolean);
  if (!diff || diff < 0) throw new Error(`Version must exceed ${current}`);
  return version;
}

export function requireGreen(run, sha) {
  if (run?.headSha !== sha || run.status !== "completed" || run.conclusion !== "success") {
    throw new Error(`No successful main CI for ${sha}`);
  }
}

export function verifyChecksum(name, bytes, sums) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (![`${hash}  ${name}`, `${hash} *${name}`].includes(sums.trimEnd())) {
    throw new Error(`Invalid checksum for ${name}`);
  }
}

const run = (cmd, ...args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const git = (...args) => run("git", ...args);
const gh = (...args) => run("gh", ...args);

function checkCI(sha) {
  const runs = gh(
    "run",
    "list",
    "--workflow",
    "ci.yml",
    "--branch",
    "main",
    "--event",
    "push",
    "--commit",
    sha,
    "--limit",
    "1",
    "--json",
    "headSha,status,conclusion",
  );
  requireGreen(JSON.parse(runs)[0], sha);
}

function tags() {
  return git("tag", "--list", "v*", "--sort=-version:refname")
    .split("\n")
    .filter((tag) => versionPattern.test(tag.slice(1)));
}

function checkVacant(version) {
  // The releases endpoint includes drafts for callers with push access.
  const existing = gh(
    "api",
    "repos/{owner}/{repo}/releases?per_page=100",
    "--paginate",
    "--jq",
    `.[] | select(.tag_name == "v${version}") | .html_url`,
  );
  if (existing) throw new Error(`Release or draft already exists: ${existing}`);
}

function prepare(command, target) {
  if (git("status", "--porcelain")) throw new Error("Use a clean release worktree");
  git("fetch", "origin", "--tags");
  const sha = git("rev-parse", "HEAD");
  if (sha !== git("rev-parse", "origin/main")) throw new Error("HEAD must match origin/main");
  if (git("tag", "--points-at", sha, "--list", "v*")) throw new Error("HEAD is already tagged");
  const [last] = tags();
  const source = readFileSync(manifest, "utf8");
  const current = JSON.parse(source).version;
  const version = nextVersion(current, last, target);
  if (last) {
    git("merge-base", "--is-ancestor", last, sha);
    const latest = gh("api", "repos/{owner}/{repo}/releases/latest", "--jq", ".tag_name");
    if (last !== latest)
      throw new Error(`Resolve ${last} before releasing again (Latest: ${latest})`);
    if (
      !git("diff", "--name-only", last, sha, "--", "apps/extension", "packages", "pnpm-lock.yaml")
    ) {
      throw new Error(`No extension changes since ${last}`);
    }
  }
  checkVacant(version);
  checkCI(sha);
  console.log(`${last ?? "First release"} -> v${version} at ${sha}`);
  if (command === "prepare" && version !== current) {
    const updated = source.replace(`"version": "${current}"`, `"version": "${version}"`);
    if (JSON.parse(updated).version !== version) throw new Error("Unexpected package format");
    writeFileSync(manifest, updated);
  }
}

function verify(tag, draft) {
  if (!tag?.startsWith("v")) throw new Error("Expected vX.Y.Z");
  const version = tag.slice(1);
  parts(version);
  const name = `sidesloth-${version}.zip`;
  const release = JSON.parse(
    gh("release", "view", tag, "--json", "tagName,isDraft,isPrerelease,assets"),
  );
  if (
    release.tagName !== tag ||
    release.isDraft !== draft ||
    release.isPrerelease ||
    release.assets.length !== 2 ||
    ![name, "SHA256SUMS"].every((file) =>
      release.assets.some((asset) => asset.name === file && asset.size > 0),
    )
  ) {
    throw new Error(`Unexpected release state or assets for ${tag}`);
  }
  if (!draft && gh("api", "repos/{owner}/{repo}/releases/latest", "--jq", ".tag_name") !== tag) {
    throw new Error(`${tag} is not Latest`);
  }
  const dir = mkdtempSync(join(tmpdir(), "sidesloth-release-"));
  try {
    gh("release", "download", tag, "--dir", dir, "--pattern", name, "--pattern", "SHA256SUMS");
    const zip = join(dir, name);
    verifyChecksum(name, readFileSync(zip), readFileSync(join(dir, "SHA256SUMS"), "utf8"));
    run("python", "-I", "scripts/release-zip.py", zip, version);
    console.log(`Verified ${draft ? "draft" : "Latest"} ${tag}: ${name} and SHA256SUMS`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [command, target, option, ...rest] = process.argv.slice(2);
  try {
    if (command === "archive" && target === undefined) {
      const version = JSON.parse(readFileSync(manifest, "utf8")).version;
      parts(version);
      const dir = "apps/extension/.output";
      const name = `sidesloth-${version}.zip`;
      const path = join(dir, name);
      run(
        "python",
        "-I",
        "scripts/release-zip.py",
        path,
        version,
        "--build",
        join(dir, "chrome-mv3"),
      );
      const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
      writeFileSync(join(dir, "SHA256SUMS"), `${hash}  ${name}\n`);
      console.log(`Verified ${name}: ${hash}`);
    } else if (command === "verify" && (!option || option === "--draft") && !rest.length) {
      verify(target, option === "--draft");
    } else if (["check", "prepare"].includes(command) && option === undefined) {
      prepare(command, target);
    } else if (command === "gate" && process.env.GITHUB_ACTIONS === "true") {
      const sha = git("rev-parse", "HEAD");
      const tag = process.env.GITHUB_REF_NAME;
      const version = JSON.parse(readFileSync(manifest, "utf8")).version;
      parts(version);
      if (
        tag !== `v${version}` ||
        tags()[0] !== tag ||
        git("rev-parse", `${tag}^{commit}`) !== sha
      ) {
        throw new Error("Expected newest version tag matching checkout and package");
      }
      git("merge-base", "--is-ancestor", sha, "origin/main");
      if (git("tag", "--points-at", sha, "--list", "v*") !== tag) {
        throw new Error("Multiple release tags on the same commit");
      }
      checkVacant(version);
      checkCI(sha);
    } else {
      throw new Error(
        "Expected check|prepare [patch|minor|major|X.Y.Z] or verify vX.Y.Z [--draft]",
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
