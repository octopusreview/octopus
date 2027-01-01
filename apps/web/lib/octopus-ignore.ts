import ignore, { type Ignore } from "ignore";

export type { Ignore };

export function parseOctopusIgnore(content: string): Ignore {
  const ig = ignore();
  ig.add(content);
  return ig;
}

/**
 * The ignore files read from a repository's root. `.octopusignore` is the
 * file's name before the rename and keeps being read. When a repository has
 * more than one, all apply; they are read in this order, so a rule in
 * `.mergwellignore` is the later one. `.mergewellignore` is the likely
 * misspelling (an extra "e"): it is read so a typo cannot leave a repository
 * without its rules.
 */
export const IGNORE_FILES = [".octopusignore", ".mergewellignore", ".mergwellignore"] as const;

/** One matcher from the ignore files that were found. Absent or empty files add nothing. */
export function parseIgnoreFiles(contents: readonly (string | null | undefined)[]): Ignore | undefined {
  const found = contents.filter((content): content is string => !!content);
  return found.length > 0 ? parseOctopusIgnore(found.join("\n")) : undefined;
}

/** Filter diff sections, removing files matched by ignore rules */
export function filterDiff(diff: string, ig: Ignore): string {
  const sections = diff.split(/(?=^diff --git )/m);
  return sections
    .filter((section) => {
      const match = section.match(/^diff --git a\/(.+?) b\/(.+)/);
      if (!match) return true;
      return !ig.ignores(match[2]);
    })
    .join("");
}

/** The review result for a diff in which the ignore files exclude every changed file. No model is called. */
export const NOTHING_TO_REVIEW = {
  findings: [],
  summary: "Every file changed here is excluded by the repository's ignore file, so there was nothing to review.",
  model: "none",
  usage: { inputTokens: 0, outputTokens: 0 },
};

/**
 * For a diff that reaches the server from outside the app's own review path
 * (the GitHub Action, the community queue): drops the files the repository's
 * ignore files exclude. `read` returns a file's content, null when the
 * repository has no such file, and throws when it cannot tell. The throw is
 * left to the caller, which stops the review: an unread ignore file must not
 * become "no rules".
 */
export async function applyIgnoreFiles(
  diff: string,
  fileTree: string[] | undefined,
  read: (file: string) => Promise<string | null>,
): Promise<{ diff: string; fileTree: string[] | undefined; nothingLeft: boolean }> {
  const contents: (string | null)[] = [];
  for (const file of IGNORE_FILES) contents.push(await read(file));
  const ig = parseIgnoreFiles(contents);
  if (!ig) return { diff, fileTree, nothingLeft: false };
  const kept = filterDiff(diff, ig);
  return {
    diff: kept,
    fileTree: fileTree?.filter((path) => !ig.ignores(path)),
    nothingLeft: /^diff --git /m.test(diff) && !/^diff --git /m.test(kept),
  };
}

/** Detect committed build artifacts / dependency folders that should not be in version control */
const MUST_NOT_COMMIT_DIRS = [
  "node_modules",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "__pycache__",
  ".turbo",
  "coverage",
  ".svelte-kit",
  ".output",
  "vendor",
  "bin",
  "obj",
  "target",
];

// Match by exact path segment, not substring. Files like `build.rs` or
// `Cargo.toml` are never flagged on their own because the filename is the
// last segment, not a directory segment. A name-based whitelist is
// intentionally avoided — it would let `node_modules/x/go.sum` slip through.
function isInsideArtifactDir(filePath: string): boolean {
  const segments = filePath.split("/");
  for (let i = 0; i < segments.length - 1; i++) {
    if (MUST_NOT_COMMIT_DIRS.includes(segments[i])) return true;
  }
  return false;
}

export function detectBadCommits(diff: string): string[] {
  const badFiles: string[] = [];
  for (const match of diff.matchAll(/^diff --git a\/(.+?) b\/(.+)/gm)) {
    const filePath = match[2];
    if (isInsideArtifactDir(filePath)) badFiles.push(filePath);
  }
  return badFiles;
}
