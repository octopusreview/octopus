/** Lockfiles the analyzer can read, by file name. `bun.lockb` is binary and is not read. */
export const LOCKFILE_NAMES = ["package-lock.json", "bun.lock", "pnpm-lock.yaml", "yarn.lock"];

export interface Lockfile {
  file: string;
  content: string;
}

const NAME = String.raw`((?:@[^@\/\s'"]+\/)?[^@\/\s'"]+)`;
// bun.lock:       "next": ["next@16.5.3", "", {...}, "sha512-..."]
const BUN = new RegExp(String.raw`\[\s*"${NAME}@(\d[^"]*)"`, "g");
// pnpm-lock.yaml: "  next@16.5.3:" (v9), "  /next@16.5.3(react@19.0.0):" (v6), "  /next/16.5.3:" (v5)
const PNPM = new RegExp(String.raw`^ +['"]?\/?${NAME}[@\/](\d+\.\d+\.\d+[^:('"\s_]*)`, "gm");
// yarn.lock:      next@^16.5.0:\n  version "16.5.3"   (berry: "next@npm:^16.5.0":\n  version: 16.5.3)
const YARN = new RegExp(String.raw`^"?${NAME}@[^\n]*:\r?\n[ \t]+version:?[ \t]+"?([^"\r\n]+)`, "gm");

/**
 * Every version of every package a lockfile installs, by package name.
 * An unreadable lockfile gives an empty map, so its packages are not checked
 * rather than checked against a guessed version.
 */
export function parseLockfile(file: string, content: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (name: string, version: unknown) => {
    if (typeof version !== "string") return;
    const list = found.get(name) ?? [];
    if (!list.includes(version)) list.push(version);
    found.set(name, list);
  };

  const base = file.split("/").pop();
  if (base === "package-lock.json") {
    try {
      const lock = JSON.parse(content) as {
        packages?: Record<string, { version?: string }>;
        dependencies?: Record<string, { version?: string }>;
      };
      for (const [path, entry] of Object.entries(lock.packages ?? {})) {
        const at = path.lastIndexOf("node_modules/");
        if (at !== -1) add(path.slice(at + "node_modules/".length), entry?.version);
      }
      // lockfileVersion 1 has no "packages"; its top-level entries are the direct installs.
      for (const [name, entry] of Object.entries(lock.dependencies ?? {})) add(name, entry?.version);
    } catch {
      // not JSON: nothing to read
    }
    return found;
  }

  const pattern = base === "bun.lock" ? BUN : base === "pnpm-lock.yaml" ? PNPM : base === "yarn.lock" ? YARN : null;
  if (pattern) for (const m of content.matchAll(pattern)) add(m[1], m[2]);
  return found;
}

/** The lockfiles in the closest folder at or above a package.json. */
export function nearestLockfiles<T extends { file: string }>(packageJsonPath: string, lockfiles: T[]): T[] {
  const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  let dir = dirOf(packageJsonPath);
  for (;;) {
    const here = lockfiles.filter((l) => dirOf(l.file) === dir);
    if (here.length > 0 || dir === "") return here;
    dir = dirOf(dir);
  }
}
