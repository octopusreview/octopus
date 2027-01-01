import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ignore from "ignore";

/**
 * The ignore files read from a repository's root, in the order the server
 * reads them: the name before the rename, a likely misspelling, the current name.
 */
export const IGNORE_FILES = [".octopusignore", ".mergewellignore", ".mergwellignore"] as const;

/**
 * Returns a test for "do the repository's ignore files exclude this path?".
 * Paths are relative to `dir`, which may sit below the repository root.
 * Every caller is about to send file contents off this machine, so a file
 * that is there and cannot be read throws, and a path the rules cannot judge
 * counts as excluded.
 */
export function ignoreCheck(dir: string): (path: string) => boolean {
  const revParse = (arg: string): string | null => {
    const r = spawnSync("git", ["rev-parse", arg], { cwd: dir, encoding: "utf8" });
    return r.status === 0 ? r.stdout.replace(/\r?\n$/, "") : null;
  };
  const root = revParse("--show-toplevel") || dir;
  const prefix = revParse("--show-prefix") ?? "";
  const found = IGNORE_FILES.map((name) => join(root, name)).filter((file) => existsSync(file));
  if (found.length === 0) return () => false;
  const rules = ignore().add(found.map((file) => readFileSync(file, "utf8")).join("\n"));
  return (path) => {
    try {
      return rules.ignores(prefix + path.replace(/^\.\//, ""));
    } catch {
      return true;
    }
  };
}

/**
 * Removes the sections of a unified diff whose file is excluded. Expects the
 * headers `DIFF_ARGS` produces. A name git still quotes (it holds a quote, a
 * backslash or a control character) is tested in its escaped form, which is
 * enough for a rule on its folder.
 */
export function filterDiff(diff: string, excluded: (path: string) => boolean): string {
  return diff
    .split(/(?=^diff --git )/m)
    .filter((section) => {
      const header = section.match(/^diff --git "?a\/.+?"? "?b\/(.+?)"?$/m);
      return !header || header.index !== 0 || !excluded(header[1]);
    })
    .join("");
}

/**
 * `git diff` with headers the filter can read whatever the user's git config
 * says: always a/ and b/ (not diff.mnemonicPrefix or diff.noprefix), and
 * non-ASCII names written as they are instead of quoted in octal.
 */
export const DIFF_ARGS = ["-c", "core.quotePath=false", "diff", "--src-prefix=a/", "--dst-prefix=b/"] as const;
