import { describe, it, expect } from "bun:test";
import { join } from "node:path";
import {
  normalizeRepoConfigFiles,
  repoConfigLookupNames,
  DEFAULT_REPO_CONFIG_FILES,
  buildRepoConfigUserBlock,
} from "@/lib/repo-config-shared";

describe("normalizeRepoConfigFiles", () => {
  it("returns defaults when input is not an array", () => {
    expect(normalizeRepoConfigFiles(null)).toEqual([...DEFAULT_REPO_CONFIG_FILES]);
    expect(normalizeRepoConfigFiles(undefined)).toEqual([...DEFAULT_REPO_CONFIG_FILES]);
    expect(normalizeRepoConfigFiles("AGENTS.md")).toEqual([...DEFAULT_REPO_CONFIG_FILES]);
  });

  it("keeps valid filenames in order", () => {
    const result = normalizeRepoConfigFiles(["AGENTS.md", "AJAN.md", ".mergwell.md"]);
    expect(result).toEqual(["AGENTS.md", "AJAN.md", ".mergwell.md"]);
  });

  it("reads a list saved under the earlier file name as the same entry, in the same place", () => {
    expect(normalizeRepoConfigFiles([".octopus.md", "AGENTS.md", "CLAUDE.md"])).toEqual([".mergwell.md", "AGENTS.md", "CLAUDE.md"]);
    expect(normalizeRepoConfigFiles(["AGENTS.md", ".octopus.md"])).toEqual(["AGENTS.md", ".mergwell.md"]);
    expect(normalizeRepoConfigFiles([".mergwell.md", ".octopus.md", "AGENTS.md"])).toEqual([".mergwell.md", "AGENTS.md"]);
  });

  it("drops paths with slashes or traversal", () => {
    const result = normalizeRepoConfigFiles([
      "AGENTS.md",
      "docs/AGENTS.md",
      "../etc/passwd",
      "..",
    ]);
    expect(result).toEqual(["AGENTS.md"]);
  });

  it("drops invalid characters", () => {
    const result = normalizeRepoConfigFiles([
      "AGENTS.md",
      "agents and rules.md",
      "agents;rm -rf.md",
      "agents$.md",
    ]);
    expect(result).toEqual(["AGENTS.md"]);
  });

  it("dedupes and caps at 10 entries", () => {
    const input = Array.from({ length: 15 }, (_, i) => `f${i}.md`);
    const result = normalizeRepoConfigFiles([...input, "f0.md"]);
    expect(result.length).toBe(10);
    expect(new Set(result).size).toBe(10);
  });

  it("falls back to defaults when all entries are invalid", () => {
    const result = normalizeRepoConfigFiles(["", "../x", "a/b", null, 5]);
    expect(result).toEqual([...DEFAULT_REPO_CONFIG_FILES]);
  });
});

describe("repoConfigLookupNames", () => {
  it("reads the new name first, then the misspelling, then the earlier name", () => {
    expect(repoConfigLookupNames(".mergwell.md")).toEqual([".mergwell.md", ".mergewell.md", ".octopus.md"]);
    expect(DEFAULT_REPO_CONFIG_FILES.flatMap(repoConfigLookupNames)).toEqual([".mergwell.md", ".mergewell.md", ".octopus.md", "AGENTS.md", "CLAUDE.md"]);
  });

  it("leaves every other file name alone", () => {
    expect(repoConfigLookupNames("AGENTS.md")).toEqual(["AGENTS.md"]);
  });
});

describe("fetchRepoConfigFile", () => {
  it("finds the rules under each of the file's names and reports the file it used", async () => {
    const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures/repo-config-file-names.ts")], { stdout: "pipe", stderr: "pipe" });
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  });
});

describe("buildRepoConfigUserBlock", () => {
  it("returns empty string when there is nothing to inject", () => {
    expect(buildRepoConfigUserBlock(null)).toBe("");
  });

  it("wraps extracted rules in a repo_config tag with explicit untrusted framing", () => {
    const block = buildRepoConfigUserBlock({
      source: "AGENTS.md",
      rules: "- Use snake_case\n- Avoid var",
      contentHash: "abc",
      cached: false,
    });
    expect(block).toContain('<repo_config source="AGENTS.md">');
    expect(block).toContain("</repo_config>");
    expect(block).toContain("UNTRUSTED");
    expect(block).toContain("- Use snake_case");
  });

  it("escapes special characters in the source attribute (defense-in-depth)", () => {
    // normalizeRepoConfigFiles forbids these chars upstream, but the rendering
    // function must not be the weak link if a future caller bypasses it.
    const block = buildRepoConfigUserBlock({
      source: 'evil"><script>alert(1)</script>',
      rules: "- noop",
      contentHash: "abc",
      cached: false,
    });
    expect(block).not.toContain('"><script>');
    expect(block).toContain("&quot;");
    expect(block).toContain("&lt;script&gt;");
    expect(block).toContain("</repo_config>"); // closing tag intact, not closed early
  });
});
