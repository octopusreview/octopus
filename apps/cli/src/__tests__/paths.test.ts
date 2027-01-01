import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  ensureOctopusHome,
  getByokPath,
  getConfigPath,
  getCredentialsPath,
  getOctopusHome,
  homeLabel,
} from "../lib/paths";

let tmpHome: string;

beforeEach(async () => {
  tmpHome = await mkdtemp(join(tmpdir(), "octp-paths-"));
  process.env.OCTOPUS_HOME = tmpHome;
});

afterEach(async () => {
  delete process.env.OCTOPUS_HOME;
  await rm(tmpHome, { recursive: true, force: true });
});

describe("getOctopusHome", () => {
  it("honors OCTOPUS_HOME when set", () => {
    expect(getOctopusHome()).toBe(tmpHome);
  });

  it("prefers MERGWELL_HOME over OCTOPUS_HOME", async () => {
    const other = await mkdtemp(join(tmpdir(), "mergwell-paths-"));
    process.env.MERGWELL_HOME = other;
    try {
      expect(getOctopusHome()).toBe(other);
    } finally {
      delete process.env.MERGWELL_HOME;
      await rm(other, { recursive: true, force: true });
    }
  });

  describe("with no override", () => {
    // os.homedir() is fixed at process start, so ask a child process whose
    // home directory is tmpHome.
    function resolveIn(home: string): string {
      const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home };
      delete env.OCTOPUS_HOME;
      delete env.MERGWELL_HOME;
      const script = `import { getOctopusHome, homeLabel } from ${JSON.stringify(join(import.meta.dir, "../lib/paths.ts"))}; console.log(getOctopusHome() + "|" + homeLabel());`;
      return Bun.spawnSync([process.execPath, "-e", script], { env }).stdout.toString().trim();
    }

    it("uses ~/.mergwell on a fresh machine", () => {
      expect(resolveIn(tmpHome)).toBe(`${join(tmpHome, ".mergwell")}|~${sep}.mergwell`);
    });

    it("keeps using ~/.octopus when only that folder exists", async () => {
      await mkdir(join(tmpHome, ".octopus"));
      expect(resolveIn(tmpHome)).toBe(`${join(tmpHome, ".octopus")}|~${sep}.octopus`);
    });

    it("uses ~/.mergwell once it exists, even beside ~/.octopus", async () => {
      await mkdir(join(tmpHome, ".octopus"));
      await mkdir(join(tmpHome, ".mergwell"));
      expect(resolveIn(tmpHome)).toBe(`${join(tmpHome, ".mergwell")}|~${sep}.mergwell`);
    });
  });
});

describe("path helpers", () => {
  it("keeps config global; puts byok + credentials under the active profile dir", () => {
    // No profiles.json yet → active profile resolves to "default".
    expect(getConfigPath()).toBe(join(tmpHome, "config.json"));
    expect(getByokPath()).toBe(join(tmpHome, "profiles", "default", "byok.json"));
    expect(getCredentialsPath()).toBe(join(tmpHome, "profiles", "default", "credentials"));
  });
});

describe("ensureOctopusHome", () => {
  it("creates the directory if absent", async () => {
    await rm(tmpHome, { recursive: true, force: true });
    await ensureOctopusHome();
    const st = await stat(tmpHome);
    expect(st.isDirectory()).toBe(true);
  });

  it("is idempotent — no error when the directory already exists", async () => {
    await ensureOctopusHome();
    await ensureOctopusHome();
    const st = await stat(tmpHome);
    expect(st.isDirectory()).toBe(true);
  });
});
