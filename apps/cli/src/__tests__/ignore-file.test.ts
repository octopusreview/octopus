import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DIFF_ARGS, filterDiff, ignoreCheck } from "../lib/ignore-file";

const section = (path: string) => `diff --git a/${path} b/${path}\n+x\n`;

describe("ignoreCheck", () => {
  let base: string;
  const dir = (name: string, files: Record<string, string> = {}) => {
    const path = join(base, name);
    mkdirSync(path, { recursive: true });
    for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
    return path;
  };

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "mergwell-ignore-"));
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("excludes nothing when the repository has no ignore file", () => {
    expect(ignoreCheck(dir("none"))("secrets/key.pem")).toBe(false);
  });

  it("reads the file under each of its names, and applies all that are there", () => {
    for (const name of [".octopusignore", ".mergewellignore", ".mergwellignore"]) {
      const excluded = ignoreCheck(dir(`one-${name}`, { [name]: "secrets/\n" }));
      expect(excluded("secrets/key.pem")).toBe(true);
      expect(excluded("src/app.ts")).toBe(false);
    }
    // No trailing newline on the first file: its last rule must not merge with the next file's first.
    const both = ignoreCheck(dir("both", { ".octopusignore": "secrets/", ".mergwellignore": "docs/\n" }));
    expect([both("secrets/key.pem"), both("docs/guide.md"), both("src/app.ts")]).toEqual([true, true, false]);
  });

  it("counts a path the rules cannot judge as excluded", () => {
    const excluded = ignoreCheck(dir("odd", { ".mergwellignore": "secrets/\n" }));
    expect(excluded("./secrets/key.pem")).toBe(true);
    expect(excluded("./src/app.ts")).toBe(false);
    expect(excluded("../outside.ts")).toBe(true);
    expect(excluded("/etc/passwd")).toBe(true);
  });

  it("throws when an ignore file is there and cannot be read", () => {
    const repo = dir("unreadable");
    mkdirSync(join(repo, ".mergwellignore")); // a folder where the file should be
    expect(() => ignoreCheck(repo)).toThrow();
  });

  it("judges paths given relative to a folder below the repository root", () => {
    const repo = dir("nested", { ".mergwellignore": "/apps/web/private/\n" });
    const sub = join(repo, "apps", "web");
    mkdirSync(sub, { recursive: true });
    expect(spawnSync("git", ["init", "-q"], { cwd: repo }).status).toBe(0);
    const excluded = ignoreCheck(sub);
    expect(excluded("private/key.ts")).toBe(true);
    expect(excluded("public/page.ts")).toBe(false);
  });
});

describe("filterDiff", () => {
  const excluded = (path: string) => path.startsWith("secrets/");

  it("drops excluded sections and keeps the rest, text before the first header included", () => {
    expect(filterDiff("preamble\n" + section("secrets/key.pem") + section("src/app.ts"), excluded)).toBe(
      "preamble\n" + section("src/app.ts"),
    );
  });

  it("reads a header git still quotes", () => {
    const quoted = String.raw`diff --git "a/secrets/we\"ird.txt" "b/secrets/we\"ird.txt"` + "\n+x\n";
    expect(filterDiff(quoted + section("src/app.ts"), excluded)).toBe(section("src/app.ts"));
  });

  it("does not treat a changed line that looks like a header as one", () => {
    const body = section("src/app.ts") + "+diff --git a/secrets/x b/secrets/x\n";
    expect(filterDiff(body, excluded)).toBe(body);
  });
});

describe("DIFF_ARGS against real git output", () => {
  let repo: string;
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "mergwell-diff-"));
    mkdirSync(join(repo, "şifreler"));
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "şifreler", "anahtar.pem"), "a\n");
    writeFileSync(join(repo, "src", "app.ts"), "b\n");
    writeFileSync(join(repo, ".mergwellignore"), "şifreler/\n");
    expect(git("init", "-q").status).toBe(0);
    // Settings that change the header's shape for a plain `git diff`.
    expect(git("config", "diff.mnemonicPrefix", "true").status).toBe(0);
    expect(git("add", "-A").status).toBe(0);
    expect(git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init").status).toBe(0);
    writeFileSync(join(repo, "şifreler", "anahtar.pem"), "a\nSECRET_LINE\n");
    writeFileSync(join(repo, "src", "app.ts"), "b\nok\n");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("leaves out a file with a non-ASCII name under a configured prefix style", () => {
    const plain = git("diff").stdout;
    expect(plain).toContain("SECRET_LINE");
    // The shape a plain diff has here is one the filter cannot read: this is what DIFF_ARGS is for.
    expect(filterDiff(plain, ignoreCheck(repo))).toContain("SECRET_LINE");

    const diff = git(...DIFF_ARGS).stdout;
    expect(diff).toContain("SECRET_LINE");
    const kept = filterDiff(diff, ignoreCheck(repo));
    expect(kept).not.toContain("SECRET_LINE");
    expect(kept).toContain("diff --git a/src/app.ts b/src/app.ts");
  });
});
