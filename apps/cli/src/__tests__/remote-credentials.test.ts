import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWatch } from "../lib/agent-watch";
import { setActiveProfileOverride } from "../lib/paths";
import { getGitRemoteUrl, parseGitRemote, stripRemoteCredentials } from "../lib/repo-resolver";

let dir: string;
const cwd = process.cwd();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "octp-remote-creds-"));
  process.env.OCTOPUS_HOME = join(dir, "home");
  setActiveProfileOverride(null);
  await mkdir(join(dir, "home", "profiles", "default"), { recursive: true });
  await mkdir(join(dir, "repo"));
  spawnSync("git", ["init", "-q"], { cwd: join(dir, "repo") });
  spawnSync("git", ["remote", "add", "origin", "https://alice:s3cret@github.com/o/r.git"], { cwd: join(dir, "repo") });
});

afterAll(async () => {
  process.chdir(cwd);
  delete process.env.OCTOPUS_HOME;
  await rm(dir, { recursive: true, force: true });
});

describe("git remote credentials", () => {
  it("are removed from the remote URL the review and repo commands send", () => {
    process.chdir(join(dir, "repo"));
    const url = getGitRemoteUrl()!;
    process.chdir(cwd);
    expect(url).toBe("https://github.com/o/r.git");
    expect(parseGitRemote(url)).toBe("o/r");
  });

  it("are not stored by agent watch", async () => {
    const res = await addWatch(join(dir, "repo"));
    expect(res.ok && res.entry.remoteUrl).toBe("https://github.com/o/r.git");
  });

  it("leave ssh remotes and the ssh user alone, dropping only a password", () => {
    expect(stripRemoteCredentials("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
    expect(stripRemoteCredentials("ssh://git@h:2222/g/r.git")).toBe("ssh://git@h:2222/g/r.git");
    expect(stripRemoteCredentials("ssh://git:pw@h/g/r.git")).toBe("ssh://git@h/g/r.git");
  });
});
