import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearCommandCredentials, setCommandCredentials } from "../lib/credentials.js";

// A stand-in site: the manifest and files the CLI downloads.
const body = "# Fix\n";
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
let manifest: unknown;
let served = body;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  const path = new URL(req.url).pathname;
  if (path === "/skills/skills.json") return Response.json(manifest);
  if (path === "/skills/mergwell-fix.md") return new Response(served);
  return new Response("not found", { status: 404 });
} });

const startDir = process.cwd();
const homeBefore = process.env.MERGWELL_HOME;
const project = mkdtempSync(join(tmpdir(), "mergwell-skills-"));
const home = join(project, "home");
const commands = join(project, ".claude", "commands");
const stateFile = join(home, "skills-state.json");
let skillsCommand: (argv: string[]) => Promise<number>;
const out: string[] = [];
const log = console.log, err = console.error;

beforeAll(async () => {
  // The command resolves .claude/commands from the working directory when it loads.
  process.chdir(project);
  process.env.MERGWELL_HOME = home;
  ({ skillsCommand } = await import("../commands/skills.js"));
});
beforeEach(() => {
  rmSync(commands, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
  mkdirSync(commands, { recursive: true }); mkdirSync(home, { recursive: true });
  served = body; out.length = 0;
  manifest = { version: 2, skills: [{ name: "mergwell-fix", title: "Fix", description: "d", filename: "mergwell-fix.md", hash: sha(body), aliases: ["octopus-fix"] }] };
  setCommandCredentials({ baseUrl: `http://127.0.0.1:${server.port}`, token: "t", orgId: "o", orgSlug: "o", orgName: "o", approvedAt: new Date().toISOString() });
  console.log = console.error = (...a: unknown[]) => { out.push(a.join(" ")); };
});
afterAll(() => {
  console.log = log; console.error = err;
  clearCommandCredentials(); server.stop(true); process.chdir(startDir);
  if (homeBefore === undefined) delete process.env.MERGWELL_HOME; else process.env.MERGWELL_HOME = homeBefore;
  rmSync(project, { recursive: true, force: true });
});
const state = () => JSON.parse(readFileSync(stateFile, "utf8")).installed as Record<string, { hash: string }>;
const run = async (...argv: string[]) => { const code = await skillsCommand(argv); console.log = log; console.error = err; return code; };

test("installing by the earlier name installs the renamed skill", async () => {
  expect(await run("install", "octopus-fix")).toBe(0);
  expect(readFileSync(join(commands, "mergwell-fix.md"), "utf8")).toBe(body);
  expect(existsSync(join(commands, "octopus-fix.md"))).toBe(false);
  expect(Object.keys(state())).toEqual(["mergwell-fix"]);
  expect(out.join("\n")).toContain("is now");
});

test("update moves a skill installed under the earlier name to the new one", async () => {
  writeFileSync(join(commands, "octopus-fix.md"), "old text\n");
  writeFileSync(join(project, "keep.md"), "not ours\n");
  writeFileSync(stateFile, JSON.stringify({ lastKnownVersion: 1, lastCheckedAt: "", installed: { "octopus-fix": { hash: sha(body), installedAt: "" } } }));
  expect(await run("update")).toBe(0);
  expect(readFileSync(join(commands, "mergwell-fix.md"), "utf8")).toBe(body);
  expect(existsSync(join(commands, "octopus-fix.md"))).toBe(false);
  expect(Object.keys(state())).toEqual(["mergwell-fix"]);
  expect(existsSync(join(project, "keep.md"))).toBe(true);
  expect(out.join("\n")).toContain("/mergwell-fix");
});

test("a renamed skill whose download does not match its hash is not installed and the old one stays", async () => {
  served = "tampered\n";
  writeFileSync(join(commands, "octopus-fix.md"), "old text\n");
  writeFileSync(stateFile, JSON.stringify({ lastKnownVersion: 1, lastCheckedAt: "", installed: { "octopus-fix": { hash: "x", installedAt: "" } } }));
  expect(await run("update")).toBe(1);
  expect(existsSync(join(commands, "mergwell-fix.md"))).toBe(false);
  expect(readFileSync(join(commands, "octopus-fix.md"), "utf8")).toBe("old text\n");
  expect(Object.keys(state())).toEqual(["octopus-fix"]);
  expect(await run("install", "octopus-fix")).toBe(1);
  expect(existsSync(join(commands, "mergwell-fix.md"))).toBe(false);
});

test("an earlier name cannot point the clean-up outside the commands folder", async () => {
  manifest = { version: 2, skills: [{ name: "mergwell-fix", title: "Fix", description: "d", filename: "mergwell-fix.md", hash: sha(body), aliases: ["../../keep"] }] };
  writeFileSync(join(project, "keep.md"), "not ours\n");
  writeFileSync(stateFile, JSON.stringify({ lastKnownVersion: 1, lastCheckedAt: "", installed: { "../../keep": { hash: "x", installedAt: "" } } }));
  expect(await run("update")).toBe(0);
  expect(existsSync(join(project, "keep.md"))).toBe(true);
});

test("a name the registry does not know is still reported", async () => {
  expect(await run("install", "octopus-nothing")).toBe(1);
  expect(out.join("\n")).toContain("not found");
});

test("install and update refuse to write through a symlinked command file", async () => {
  const outside = join(mkdtempSync(join(tmpdir(), "mergwell-outside-")), "target.md");
  writeFileSync(outside, "untouched\n");
  symlinkSync(outside, join(commands, "mergwell-fix.md"));
  expect(await run("install", "mergwell-fix")).toBe(1);
  writeFileSync(stateFile, JSON.stringify({ lastKnownVersion: 1, lastCheckedAt: "", installed: { "mergwell-fix": { hash: "x", installedAt: "" } } }));
  expect(await run("update")).toBe(1);
  expect(readFileSync(outside, "utf8")).toBe("untouched\n");
  rmSync(outside, { force: true });
});

test("install refuses a .claude folder that links outside the project", async () => {
  const outside = mkdtempSync(join(tmpdir(), "mergwell-outside-"));
  rmSync(join(project, ".claude"), { recursive: true, force: true });
  symlinkSync(outside, join(project, ".claude"));
  try {
    expect(await run("install", "mergwell-fix")).toBe(1);
    expect(existsSync(join(outside, "commands"))).toBe(false);
  } finally {
    rmSync(join(project, ".claude"), { force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
