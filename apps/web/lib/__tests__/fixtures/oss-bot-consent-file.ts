import { mock } from "bun:test";
import assert from "node:assert/strict";

// A stand-in repository: `files` is what exists on the default branch, `asked` is what was read and with which token.
let files: string[] = [];
let asked: { path: string; token: unknown }[] = [];
mock.module("server-only", () => ({}));
mock.module("@/lib/github", () => ({
  getFileContent: async (...args: unknown[]) => {
    asked.push({ path: args[4] as string, token: args[5] });
    return files.includes(args[4] as string) ? "" : null; // an empty file is still a file
  },
}));
const { hasConsentFile } = await import("@/lib/oss-bot");
const consent = async (present: string[]) => { files = present; asked = []; return hasConsentFile("acme", "app", "main", "bot-token"); };

assert.equal(await consent([".github/mergwell.yml"]), true);
assert.deepEqual(asked, [{ path: ".github/mergwell.yml", token: "bot-token" }]);
// A repository that opted in before the rename stays opted in.
assert.equal(await consent([".github/octopus.yml"]), true);
assert.deepEqual(asked.map(a => a.path), [".github/mergwell.yml", ".github/octopus.yml"]);
// Nothing else is consent: no file, a workflow of the same name, a near miss.
assert.equal(await consent([]), false);
assert.equal(await consent([".github/workflows/mergwell.yml", ".github/mergewell.yml", "mergwell.yml", ".github/mergwell.yaml"]), false);
assert.ok(asked.every(a => a.token === "bot-token"));
