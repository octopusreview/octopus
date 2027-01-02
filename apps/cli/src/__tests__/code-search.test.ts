import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { resolve } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { containedPath, extractKeywords, fileReadSearch, grepSearch, runCodeSearch } from "../lib/code-search";

describe("containedPath (path-traversal guard, lexical)", () => {
  const root = "/tmp/repo";

  it("allows files inside the repo (and the root itself)", () => {
    expect(containedPath(root, "src/a.ts")).toBe(resolve(root, "src/a.ts"));
    expect(containedPath(root, "a.ts")).toBe(resolve(root, "a.ts"));
    expect(containedPath(root, ".")).toBe(resolve(root));
  });

  it("rejects traversal and absolute escapes", () => {
    expect(containedPath(root, "../../etc/passwd")).toBeNull();
    expect(containedPath(root, "../sibling/x")).toBeNull();
    expect(containedPath(root, "/etc/passwd")).toBeNull();
    expect(containedPath(root, "src/../../escape")).toBeNull();
  });
});

describe("containedPath (symlink-escape guard)", () => {
  let base: string;
  let repo: string;

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "octp-cs-"));
    repo = join(base, "repo");
    mkdirSync(repo);
    const secret = join(base, "secret");
    mkdirSync(secret);
    writeFileSync(join(secret, "id_rsa"), "TOPSECRET-KEY-MATERIAL");
    // A searchable-extension file outside the repo, so grepSearch WOULD match it
    // if a symlink were followed — gives the --no-follow / lstat-skip test teeth.
    writeFileSync(join(secret, "out.ts"), "const x = 'LEAKTOKEN_8123';\n");
    writeFileSync(join(repo, "real.ts"), "const ok = true;\n");
    // An in-repo file symlink and dir symlink that point OUTSIDE the repo.
    symlinkSync(join(secret, "id_rsa"), join(repo, "leak")); // repo/leak -> ../secret/id_rsa
    symlinkSync(secret, join(repo, "dirlink")); // repo/dirlink -> ../secret
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it("allows a genuine in-repo file", () => {
    expect(containedPath(repo, "real.ts")).toBe(resolve(repo, "real.ts"));
  });

  it("rejects an in-repo symlink that resolves outside the repo", () => {
    expect(containedPath(repo, "leak")).toBeNull();
    expect(containedPath(repo, "dirlink/id_rsa")).toBeNull();
  });

  it("fileReadSearch refuses to read through an escaping symlink", async () => {
    const res = await fileReadSearch(["leak", "dirlink/id_rsa"], repo);
    expect(res.results).toHaveLength(0);
    expect(res.summary).not.toContain("TOPSECRET");
  });

  it("grepSearch does not match through an escaping symlink (rg --no-follow / node lstat-skip)", async () => {
    // The out-of-repo file contains a unique token; a grep for it from inside the
    // repo must NOT find it via the dirlink symlink, whether the backend is
    // ripgrep (invoked with --no-follow) or the pure-Node walker (lstat-skip).
    // A leak would surface as a hit + an "out.ts" header in the summary.
    const res = await grepSearch("LEAKTOKEN_8123", repo);
    expect(res.results).toHaveLength(0);
    expect(res.summary).not.toContain("out.ts");
  });
});

describe("extractKeywords", () => {
  it("drops stop-words; keeps content words, identifiers, and quoted phrases", () => {
    const kw = extractKeywords('where do we validate the "oct_ token" prefix in parseToken');
    expect(kw).toContain("validate");
    expect(kw).toContain("prefix");
    expect(kw).toContain("parseToken"); // camelCase identifier (prioritised)
    expect(kw).toContain("oct_ token"); // quoted phrase
    expect(kw).not.toContain("the");
    expect(kw).not.toContain("do");
    expect(kw.length).toBeLessThanOrEqual(10);
  });
});

describe("runCodeSearch and the ignore file", () => {
  let repo: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "octp-cs-ignore-"));
    mkdirSync(join(repo, "secrets"));
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "secrets", "token.ts"), "export const token = 'IGNOREDTOKEN_7731';\n");
    writeFileSync(join(repo, "src", "app.ts"), "export const visible = 'IGNOREDTOKEN_7731';\n");
    // Anchored to the root, so only the resolved path matches it.
    writeFileSync(join(repo, ".mergwellignore"), "/secrets/\n");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("leaves excluded files out of grep and semantic results", async () => {
    for (const type of ["grep", "semantic"]) {
      const res = await runCodeSearch(type, "IGNOREDTOKEN_7731", {}, repo);
      expect(res.results.map((r) => r.file)).toEqual(["src/app.ts"]);
      expect(res.summary).not.toContain("secrets/token.ts");
    }
  });

  it("does not read an excluded file on request, however the path is written", async () => {
    const res = await runCodeSearch("file-read", "", { filePaths: ["secrets/token.ts", "src/../secrets/token.ts", "./secrets/token.ts", "src/app.ts"] }, repo);
    expect(res.results.map((r) => r.file)).toEqual(["src/app.ts"]);
    expect(res.summary).not.toContain("token = ");
  });

  it("fails the task when the ignore file cannot be read", async () => {
    const broken = mkdtempSync(join(tmpdir(), "octp-cs-ignore-broken-"));
    mkdirSync(join(broken, ".mergwellignore"));
    try {
      await expect(runCodeSearch("grep", "x", {}, broken)).rejects.toThrow();
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });
});

describe("runCodeSearch and private files", () => {
  let repo: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "octp-cs-private-"));
    spawnSync("git", ["init", "-q"], { cwd: repo });
    mkdirSync(join(repo, "src"));
    mkdirSync(join(repo, "build"));
    writeFileSync(join(repo, ".gitignore"), "build/\n*.local.ts\n");
    writeFileSync(join(repo, ".env"), "API_KEY=PRIVATE_1\n");
    writeFileSync(join(repo, ".env.production"), "API_KEY=PRIVATE_2\n");
    writeFileSync(join(repo, "build", "out.ts"), "PRIVATE_3\n");
    writeFileSync(join(repo, "src", "dev.local.ts"), "PRIVATE_4\n");
    writeFileSync(join(repo, "src", "app.ts"), "export const ok = 1;\n");
    symlinkSync(join(repo, ".git", "config"), join(repo, "src", "cfg"));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("does not read .git contents, .env files or git-ignored files", async () => {
    const paths = [".git/config", ".GIT/config", ".env", ".env.production", "build/out.ts", "src/dev.local.ts", "src/cfg"];
    for (const fp of paths) {
      const res = await runCodeSearch("file-read", "", { filePaths: [fp] }, repo);
      expect(res.results).toEqual([]);
    }
    const ok = await runCodeSearch("file-read", "", { filePaths: ["src/app.ts"] }, repo);
    expect(ok.results.map((r) => r.file)).toEqual(["src/app.ts"]);
  });
});
