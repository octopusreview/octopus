import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensureRepoIndexed } from "../lib/local-index";

it("ships no temporary evidence scripts", () => {
  const stray = readdirSync(resolve(import.meta.dir, "../..")).filter((f) =>
    f.startsWith("__evidence"),
  );
  expect(stray).toEqual([]);
});

describe("ensureRepoIndexed file boundary", () => {
  const originalCwd = process.cwd();
  const originalFetch = globalThis.fetch;
  let base: string;
  let repo: string;
  let elsewhere: string;

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "octp-local-index-"));
    repo = join(base, "repo");
    elsewhere = join(base, "elsewhere");
    const outside = join(base, "outside");
    mkdirSync(repo);
    mkdirSync(elsewhere);
    mkdirSync(outside);

    writeFileSync(join(repo, "safe.ts"), "export const source = 'REPOSITORY_CONTENT';\n");
    writeFileSync(join(elsewhere, "safe.ts"), "export const source = 'PROCESS_CWD_DECOY';\n");
    writeFileSync(join(outside, "secret.ts"), "export const token = 'OUTSIDE_SECRET_8123';\n");
    symlinkSync(join(outside, "secret.ts"), join(repo, "leak.ts"));

    expect(spawnSync("git", ["init", "-q"], { cwd: repo }).status).toBe(0);
    expect(spawnSync("git", ["add", "--", "safe.ts", "leak.ts"], { cwd: repo }).status).toBe(0);
  });

  afterAll(() => {
    process.chdir(originalCwd);
    globalThis.fetch = originalFetch;
    rmSync(base, { recursive: true, force: true });
  });

  it("reads from the supplied repository root and never uploads tracked symlink targets", async () => {
    const uploads: Array<{ files: Array<{ path: string; content: string }> }> = [];
    globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      uploads.push(JSON.parse(String(init?.body)) as (typeof uploads)[number]);
      return new Response(JSON.stringify({ error: "already managed" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    process.chdir(elsewhere);
    const fromOtherCwd = await ensureRepoIndexed(
      { baseUrl: "https://octopus.example", token: "token" },
      "https://github.com/example/repo.git",
      repo,
      { tty: false },
    );

    process.chdir(repo);
    const fromRepoCwd = await ensureRepoIndexed(
      { baseUrl: "https://octopus.example", token: "token" },
      "https://github.com/example/repo.git",
      repo,
      { tty: false },
    );

    expect(fromOtherCwd).toEqual({ ok: true, kind: "platform-managed" });
    expect(fromRepoCwd).toEqual({ ok: true, kind: "platform-managed" });
    expect(uploads).toHaveLength(2);
    for (const upload of uploads) {
      expect(upload.files).toEqual([
        { path: "safe.ts", content: "export const source = 'REPOSITORY_CONTENT';\n" },
      ]);
      expect(JSON.stringify(upload)).not.toContain("PROCESS_CWD_DECOY");
      expect(JSON.stringify(upload)).not.toContain("OUTSIDE_SECRET_8123");
    }
  });
});

describe("ensureRepoIndexed and the ignore file", () => {
  const originalFetch = globalThis.fetch;
  let repo: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "octp-local-index-ignore-"));
    mkdirSync(join(repo, "secrets"));
    writeFileSync(join(repo, "safe.ts"), "export const source = 'REPOSITORY_CONTENT';\n");
    writeFileSync(join(repo, "secrets", "token.ts"), "export const token = 'IGNORED_SECRET_5521';\n");
    writeFileSync(join(repo, ".mergwellignore"), "secrets/\n");
    expect(spawnSync("git", ["init", "-q"], { cwd: repo }).status).toBe(0);
    expect(spawnSync("git", ["add", "-A"], { cwd: repo }).status).toBe(0);
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    rmSync(repo, { recursive: true, force: true });
  });

  const index = async () => {
    const uploads: Array<{ files: Array<{ path: string; content: string }> }> = [];
    globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
      uploads.push(JSON.parse(String(init?.body)) as (typeof uploads)[number]);
      return new Response(JSON.stringify({ error: "already managed" }), { status: 409, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await ensureRepoIndexed({ baseUrl: "https://octopus.example", token: "token" }, "https://github.com/example/repo.git", repo, { tty: false });
    return uploads;
  };

  it("does not upload a tracked file the ignore file excludes", async () => {
    const uploads = await index();
    expect(uploads).toHaveLength(1);
    expect(uploads[0].files.map((file) => file.path)).toEqual(["safe.ts"]);
    expect(JSON.stringify(uploads)).not.toContain("IGNORED_SECRET_5521");
  });

  it("uploads nothing when the ignore file cannot be read", async () => {
    rmSync(join(repo, ".mergwellignore"));
    mkdirSync(join(repo, ".mergwellignore")); // a folder where the file should be
    let uploads: Awaited<ReturnType<typeof index>> = [];
    await expect((async () => { uploads = await index(); })()).rejects.toThrow();
    expect(uploads).toHaveLength(0);
  });
});
