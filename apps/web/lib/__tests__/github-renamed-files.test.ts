import { describe, expect, it } from "bun:test";
import { fetchGitHubReviewInput } from "@/lib/github-review-input";
import { prepareReviewInput, sha256, type ReviewInput } from "@/lib/review-coverage";
import { parseDiffLines, buildInlineComments } from "@/lib/review-helpers";

const head = "1".repeat(40), base = "2".repeat(40), blob = "f7ffdf2126".padEnd(40, "a");
const from = ".octopusignore", to = "config/.mergwellignore";
const file = { filename: to, previous_filename: from, status: "renamed", additions: 0, deletions: 0, sha: blob };
const diff = `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;
async function fetch(files: unknown[] = [file], rawDiff = diff) {
  return (await fetchGitHubReviewInput({ expectedHead: head, maxPatchChars: 1000,
    fetchDiff: async () => rawDiff,
    readJson: async suffix => suffix ? files : { head: { sha: head }, base: { sha: base }, changed_files: files.length },
  })).input;
}

describe("verified rename-only GitHub files", () => {
  for (const patch of [undefined, null]) it(`supplies the rename as a declaration with ${patch} patch`, async () => {
    // Through JSON, as a stored review input is read back.
    const input = JSON.parse(JSON.stringify(await fetch([{ ...file, patch }]))) as ReviewInput;
    const prepared = prepareReviewInput(input, { maxChars: 1000 });
    expect(prepared.coverage.complete).toBe(true);
    expect(prepared.diff).toBe(diff + "Renamed without content changes\n");
    expect(prepared.coverage.files[0]).toMatchObject({ state: "supplied", previousPath: from, hunks: [], suppliedChars: prepared.diff.length, suppliedSha256: sha256(prepared.diff) });
    const omitted = prepareReviewInput(input, { maxChars: prepared.diff.length - 1 });
    expect(omitted.coverage.files[0].state).toBe("omitted");
    expect(omitted.coverage.complete).toBe(false);
  });

  it("completes a pull request that mixes a rename with real hunks, and maps no inline comment onto the rename", async () => {
    const real = { filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, sha: "b".repeat(40), patch: "@@ -20,2 +20,2 @@\n context\n-old\n+new\n" };
    const raw = `diff --git a/src/a.ts b/src/a.ts\nindex 1111111..2222222 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n${real.patch}` + diff;
    const prepared = prepareReviewInput(await fetch([real, file], raw), { maxChars: 2000 });
    expect(prepared.coverage.files.map(f => f.state)).toEqual(["supplied", "supplied"]);
    expect(prepared.coverage.complete).toBe(true);
    const lines = parseDiffLines(prepared.diff);
    const finding = { filePath: to, startLine: 1, endLine: 1, severity: "🟡", title: "t", description: "d", category: "quality", suggestion: "", confidence: 90 };
    expect(buildInlineComments([finding], lines)).toEqual([]);
    expect(buildInlineComments([{ ...finding, filePath: "src/a.ts", startLine: 21, endLine: 21 }], lines)).toMatchObject([{ path: "src/a.ts", line: 21 }]);
  });

  const invalid = [
    { additions: 1 }, { additions: undefined }, { deletions: 1 }, { deletions: undefined }, { sha: undefined }, { sha: "0".repeat(40) },
    { status: "modified" }, { status: "added" }, { status: "copied" }, { previous_filename: undefined }, { previous_filename: to },
    { previous_filename: "other" }, { previous_filename: "../outside" }, { patch: "" },
  ];
  for (const change of invalid) it(`rejects contradictory metadata ${JSON.stringify(change)}`, async () => {
    const prepared = prepareReviewInput(await fetch([{ ...file, ...change }]), { maxChars: 1000 });
    expect(prepared.coverage.complete).toBe(false);
    expect(prepared.coverage.files[0].state).toBe("unavailable");
  });

  it("leaves a renamed file that carries a patch to the normal hunk path", async () => {
    const prepared = prepareReviewInput(await fetch([{ ...file, patch: "@@ -1 +1 @@\n-a\n+b\n" }]), { maxChars: 1000 });
    expect(prepared.coverage.files[0].renamedEvidence).toBeUndefined();
    expect(prepared.diff).not.toContain("Renamed without content changes");
    expect(prepared.coverage.complete).toBe(false); // the counts say 0/0, the patch says 1/1
  });

  // Anything but the bare four lines means the content, the mode or the pairing is not proven unchanged.
  for (const raw of ["", diff + diff, diff + "extra\n", diff.slice(0, -1), diff.replace("100%", "99%"),
    diff.replace("similarity index 100%\n", "old mode 100644\nnew mode 100755\nsimilarity index 100%\n"),
    diff + "index 1111111..2222222 100644\nBinary files differ\n", diff + "@@ -1 +1 @@\n-a\n+hidden\n",
    diff.replace(`rename from ${from}`, "rename from other"), diff.replace(`a/${from}`, "a/other")]) {
    it(`rejects incomplete or conflicting section ${JSON.stringify(raw)}`, async () => {
      expect(prepareReviewInput(await fetch([file], raw), { maxChars: 1000 }).coverage.complete).toBe(false);
    });
  }

  it("revalidates stored evidence against the current input", async () => {
    const input = await fetch();
    for (const mutate of [
      (i: ReviewInput) => { i.headSha = "3".repeat(40); },
      (i: ReviewInput) => { i.baseSha = null; },
      (i: ReviewInput) => { i.provider = "gitlab"; },
      (i: ReviewInput) => { i.files[0].blobSha = "c".repeat(40); },
      (i: ReviewInput) => { i.files[0].path = "src/auth.ts"; },
      (i: ReviewInput) => { i.files[0].previousPath = "src/auth.ts"; },
      (i: ReviewInput) => { i.files[0].additions = 3; },
      (i: ReviewInput) => { i.files[0].unavailable = "retained budget exceeded"; },
      (i: ReviewInput) => { (i.files[0].renamedEvidence as unknown as Record<string, unknown>).extra = true; },
    ]) {
      const copy = structuredClone(input); mutate(copy);
      expect(prepareReviewInput(copy, { maxChars: 1000 }).coverage.files[0].state).toBe("unavailable");
    }
  });
});
