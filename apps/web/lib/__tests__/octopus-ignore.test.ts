import { describe, it, expect } from "bun:test";
import { IGNORE_FILES, applyIgnoreFiles, diffSectionPath, parseIgnoreFiles, parseOctopusIgnore, filterDiff, detectBadCommits } from "@/lib/octopus-ignore";

const SAMPLE_DIFF = `diff --git a/src/index.ts b/src/index.ts
index abc123..def456 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,3 +1,4 @@
 import { app } from "./app";
+import { logger } from "./logger";

 app.listen(3000);
diff --git a/tests/index.test.ts b/tests/index.test.ts
index 111222..333444 100644
--- a/tests/index.test.ts
+++ b/tests/index.test.ts
@@ -1,3 +1,5 @@
 import { describe, it } from "bun:test";
+import { app } from "../src/app";
+
 describe("app", () => {
diff --git a/docs/README.md b/docs/README.md
index aaa111..bbb222 100644
--- a/docs/README.md
+++ b/docs/README.md
@@ -1 +1,2 @@
 # My App
+Some docs here
`;

describe("parseOctopusIgnore", () => {
  it("returns an ignore instance", () => {
    const ig = parseOctopusIgnore("*.log\nnode_modules/");
    expect(ig).toBeDefined();
    expect(typeof ig.ignores).toBe("function");
  });

  it("ignores matching paths", () => {
    const ig = parseOctopusIgnore("*.log\ndist/\n*.min.js");
    expect(ig.ignores("app.log")).toBe(true);
    expect(ig.ignores("dist/bundle.js")).toBe(true);
    expect(ig.ignores("app.min.js")).toBe(true);
  });

  it("does not ignore non-matching paths", () => {
    const ig = parseOctopusIgnore("*.log\ndist/");
    expect(ig.ignores("src/index.ts")).toBe(false);
    expect(ig.ignores("package.json")).toBe(false);
  });

  it("handles comments and empty lines", () => {
    const ig = parseOctopusIgnore("# This is a comment\n\n*.log\n\n# Another comment\ndist/");
    expect(ig.ignores("app.log")).toBe(true);
    expect(ig.ignores("dist/file.js")).toBe(true);
    expect(ig.ignores("src/index.ts")).toBe(false);
  });

  it("handles negation patterns", () => {
    const ig = parseOctopusIgnore("*.js\n!important.js");
    expect(ig.ignores("bundle.js")).toBe(true);
    expect(ig.ignores("important.js")).toBe(false);
  });
});

describe("filterDiff", () => {
  it("removes diff sections for ignored files", () => {
    const ig = parseOctopusIgnore("docs/");
    const filtered = filterDiff(SAMPLE_DIFF, ig);
    expect(filtered).toContain("src/index.ts");
    expect(filtered).toContain("tests/index.test.ts");
    expect(filtered).not.toContain("docs/README.md");
  });

  it("keeps all sections when nothing is ignored", () => {
    const ig = parseOctopusIgnore("*.log");
    const filtered = filterDiff(SAMPLE_DIFF, ig);
    expect(filtered).toContain("src/index.ts");
    expect(filtered).toContain("tests/index.test.ts");
    expect(filtered).toContain("docs/README.md");
  });

  it("removes all sections when everything is ignored", () => {
    const ig = parseOctopusIgnore("src/\ntests/\ndocs/");
    const filtered = filterDiff(SAMPLE_DIFF, ig);
    expect(filtered.trim()).toBe("");
  });

  it("handles empty diff", () => {
    const ig = parseOctopusIgnore("*.log");
    const filtered = filterDiff("", ig);
    expect(filtered).toBe("");
  });

  it("handles wildcard patterns", () => {
    const ig = parseOctopusIgnore("*.test.ts");
    const filtered = filterDiff(SAMPLE_DIFF, ig);
    expect(filtered).toContain("src/index.ts");
    expect(filtered).not.toContain("tests/index.test.ts");
    expect(filtered).toContain("docs/README.md");
  });
});

describe("detectBadCommits", () => {
  it("detects node_modules in diff", () => {
    const diff = `diff --git a/node_modules/lodash/index.js b/node_modules/lodash/index.js
+++ b/node_modules/lodash/index.js
@@ -0,0 +1 @@
+module.exports = {};`;
    const bad = detectBadCommits(diff);
    expect(bad).toContain("node_modules/lodash/index.js");
  });

  it("detects .next directory in diff", () => {
    const diff = `diff --git a/.next/build.js b/.next/build.js
+++ b/.next/build.js
@@ -0,0 +1 @@
+console.log("build");`;
    const bad = detectBadCommits(diff);
    expect(bad.length).toBe(1);
    expect(bad[0]).toContain(".next/");
  });

  it("detects dist directory in diff", () => {
    const diff = `diff --git a/dist/bundle.js b/dist/bundle.js
+++ b/dist/bundle.js
@@ -0,0 +1 @@
+var a=1;`;
    const bad = detectBadCommits(diff);
    expect(bad).toContain("dist/bundle.js");
  });

  it("detects __pycache__ in diff", () => {
    const diff = `diff --git a/__pycache__/app.cpython-311.pyc b/__pycache__/app.cpython-311.pyc
+++ b/__pycache__/app.cpython-311.pyc`;
    const bad = detectBadCommits(diff);
    expect(bad.length).toBe(1);
  });

  it("detects multiple bad directories", () => {
    const diff = `diff --git a/node_modules/x/y.js b/node_modules/x/y.js
--- a/node_modules/x/y.js
+++ b/node_modules/x/y.js
+module.exports = {}
diff --git a/dist/main.js b/dist/main.js
--- a/dist/main.js
+++ b/dist/main.js
+console.log("built")
diff --git a/coverage/lcov.info b/coverage/lcov.info
--- a/coverage/lcov.info
+++ b/coverage/lcov.info
+TN:`;
    const bad = detectBadCommits(diff);
    // Each diff section targets a known bad directory: node_modules, dist, coverage
    expect(bad.length).toBe(3);
  });

  it("returns empty array for clean diff", () => {
    const bad = detectBadCommits(SAMPLE_DIFF);
    expect(bad).toEqual([]);
  });

  it("returns empty array for empty diff", () => {
    const bad = detectBadCommits("");
    expect(bad).toEqual([]);
  });

  it("detects vendor directory", () => {
    const diff = `diff --git a/vendor/lib/pkg.go b/vendor/lib/pkg.go
+++ b/vendor/lib/pkg.go`;
    const bad = detectBadCommits(diff);
    expect(bad.length).toBe(1);
  });

  it("does not flag Rust build.rs nested under a directory containing 'build' as substring", () => {
    // Regression: scripts/axbuild/src/test/build.rs was flagged because
    // 'axbuild/' contains the substring 'build/'.
    const diff = `diff --git a/scripts/axbuild/src/test/build.rs b/scripts/axbuild/src/test/build.rs
+++ b/scripts/axbuild/src/test/build.rs`;
    expect(detectBadCommits(diff)).toEqual([]);
  });

  it("does not flag build.rs in any directory", () => {
    const diff = `diff --git a/crates/foo/build.rs b/crates/foo/build.rs
+++ b/crates/foo/build.rs`;
    expect(detectBadCommits(diff)).toEqual([]);
  });

  it("does not flag Cargo.toml or Cargo.lock", () => {
    const diff = `diff --git a/Cargo.toml b/Cargo.toml
+++ b/Cargo.toml
diff --git a/Cargo.lock b/Cargo.lock
+++ b/Cargo.lock`;
    expect(detectBadCommits(diff)).toEqual([]);
  });

  it("flags real Rust build artifacts in target/", () => {
    const diff = `diff --git a/target/debug/foo b/target/debug/foo
+++ b/target/debug/foo`;
    const bad = detectBadCommits(diff);
    expect(bad).toContain("target/debug/foo");
  });

  it("flags files inside build/ directory but not files merely named build.*", () => {
    const diff = `diff --git a/build/output.o b/build/output.o
+++ b/build/output.o`;
    expect(detectBadCommits(diff)).toContain("build/output.o");
  });

  it("does not flag root-level config files (package.json, go.mod, pyproject.toml)", () => {
    const diff = `diff --git a/package.json b/package.json
+++ b/package.json
diff --git a/go.mod b/go.mod
+++ b/go.mod
diff --git a/pyproject.toml b/pyproject.toml
+++ b/pyproject.toml`;
    expect(detectBadCommits(diff)).toEqual([]);
  });

  it("flags config-named files when they appear inside an artifact dir (no whitelist bypass)", () => {
    // A file named go.sum / Cargo.toml / package.json must NOT be allowed to
    // smuggle itself in via node_modules/, target/, etc.
    const diff = `diff --git a/node_modules/evil/go.sum b/node_modules/evil/go.sum
+++ b/node_modules/evil/go.sum
diff --git a/target/junk/Cargo.toml b/target/junk/Cargo.toml
+++ b/target/junk/Cargo.toml
diff --git a/dist/some/package.json b/dist/some/package.json
+++ b/dist/some/package.json`;
    const bad = detectBadCommits(diff);
    expect(bad).toContain("node_modules/evil/go.sum");
    expect(bad).toContain("target/junk/Cargo.toml");
    expect(bad).toContain("dist/some/package.json");
  });

  it("does not flag files in a directory whose name merely contains an artifact pattern as substring", () => {
    // 'rebuild/', 'distribution/', 'mybuild/' all contain artifact names as substrings
    // but are not themselves the artifact directory.
    const diff = `diff --git a/rebuild/src/main.rs b/rebuild/src/main.rs
+++ b/rebuild/src/main.rs
diff --git a/distribution/notes.md b/distribution/notes.md
+++ b/distribution/notes.md
diff --git a/mybuild/lib.go b/mybuild/lib.go
+++ b/mybuild/lib.go`;
    expect(detectBadCommits(diff)).toEqual([]);
  });
});

describe("parseIgnoreFiles", () => {
  it("reads the earlier name first, then the misspelt name, then the current name", () => {
    expect([...IGNORE_FILES]).toEqual([".octopusignore", ".mergewellignore", ".mergwellignore"]);
  });

  it("gives no matcher when no ignore file has content", () => {
    expect(parseIgnoreFiles([])).toBeUndefined();
    expect(parseIgnoreFiles([null, undefined, ""])).toBeUndefined();
  });

  it("applies one file alone", () => {
    const ig = parseIgnoreFiles([null, "docs/\n"]);
    expect(ig?.ignores("docs/guide.md")).toBe(true);
    expect(ig?.ignores("src/index.ts")).toBe(false);
  });

  it("applies both files when a repository has both", () => {
    // No trailing newline on the first file: its last rule must not merge with the next file's first.
    const ig = parseIgnoreFiles(["secrets/", "docs/\n"]);
    expect(ig?.ignores("secrets/key.pem")).toBe(true);
    expect(ig?.ignores("docs/guide.md")).toBe(true);
    expect(ig?.ignores("src/index.ts")).toBe(false);
  });

  it("lets a rule in the later file re-include a path, as within one file", () => {
    const ig = parseIgnoreFiles(["*.md\n", "!README.md\n"]);
    expect(ig?.ignores("notes.md")).toBe(true);
    expect(ig?.ignores("README.md")).toBe(false);
  });
});

describe("applyIgnoreFiles", () => {
  const ignored = "diff --git a/secrets/key.pem b/secrets/key.pem\n+x\n";
  const kept = "diff --git a/src/app.ts b/src/app.ts\n+x\n";
  const reader = (files: Record<string, string>) => async (file: string) => files[file] ?? null;

  it("reads every ignore file name and changes nothing when the repository has none", async () => {
    const asked: string[] = [];
    const result = await applyIgnoreFiles(ignored + kept, ["secrets/key.pem"], async (file) => { asked.push(file); return null; });
    expect(asked).toEqual([...IGNORE_FILES]);
    expect(result).toEqual({ diff: ignored + kept, fileTree: ["secrets/key.pem"], nothingLeft: false });
  });

  it("drops excluded files from the diff and from the file tree", async () => {
    const result = await applyIgnoreFiles(ignored + kept, ["secrets/key.pem", "src/app.ts"], reader({ ".mergwellignore": "secrets/\n" }));
    expect(result).toEqual({ diff: kept, fileTree: ["src/app.ts"], nothingLeft: false });
  });

  it("applies rules from more than one file, and works without a file tree", async () => {
    const result = await applyIgnoreFiles(ignored + kept, undefined, reader({ ".octopusignore": "secrets/", ".mergewellignore": "src/" }));
    expect(result).toEqual({ diff: "", fileTree: undefined, nothingLeft: true });
  });

  it("reports nothing left only when files were there to exclude", async () => {
    expect((await applyIgnoreFiles(ignored, undefined, reader({ ".mergwellignore": "secrets/" }))).nothingLeft).toBe(true);
    expect((await applyIgnoreFiles("", undefined, reader({ ".mergwellignore": "secrets/" }))).nothingLeft).toBe(false);
  });

  it("passes on a failed read instead of treating it as no rules", async () => {
    await expect(applyIgnoreFiles(ignored, undefined, async () => { throw new Error("unreadable"); })).rejects.toThrow("unreadable");
  });
});

describe("diffSectionPath", () => {
  it("reads a plain header", () => {
    expect(diffSectionPath("diff --git a/src/app.ts b/src/app.ts\n+x\n")).toBe("src/app.ts");
  });

  it("decodes a path git quoted because it is not ASCII", () => {
    // What `git diff` prints for şifreler/anahtar.pem.
    const header = String.raw`diff --git "a/\305\237ifreler/anahtar.pem" "b/\305\237ifreler/anahtar.pem"`;
    expect(diffSectionPath(header + "\n+x\n")).toBe("şifreler/anahtar.pem");
  });

  it("decodes escaped quotes, backslashes and control characters", () => {
    expect(diffSectionPath(String.raw`diff --git "a/we\"ird.txt" "b/we\"ird.txt"` + "\n")).toBe('we"ird.txt');
    expect(diffSectionPath(String.raw`diff --git "a/a\\b\tc" "b/a\\b\tc"` + "\n")).toBe("a\\b\tc");
  });

  it("reads the new path of a rename when only one side is quoted", () => {
    expect(diffSectionPath(String.raw`diff --git a/old.txt "b/\303\274ber.txt"` + "\n")).toBe("über.txt");
    expect(diffSectionPath(String.raw`diff --git "a/\303\274ber.txt" b/new.txt` + "\n")).toBe("new.txt");
  });

  it("gives nothing for text that is not a section header", () => {
    expect(diffSectionPath("index abc..def 100644\n")).toBeUndefined();
    expect(diffSectionPath("+diff --git a/x b/x\n")).toBeUndefined();
  });
});

describe("filterDiff with quoted paths", () => {
  it("drops a file whose name git quoted", () => {
    const quoted = String.raw`diff --git "a/\305\237ifreler/anahtar.pem" "b/\305\237ifreler/anahtar.pem"` + "\n+secret\n";
    const plain = "diff --git a/src/app.ts b/src/app.ts\n+x\n";
    expect(filterDiff(quoted + plain, parseOctopusIgnore("şifreler/\n"))).toBe(plain);
  });
});
