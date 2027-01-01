import { mock } from "bun:test";
import assert from "node:assert/strict";

// A stand-in repository: `files` is what exists on the branch, `asked` is what was read, in order.
let files: Record<string, string> = {};
let asked: string[] = [];
const getFileContent = async (...args: unknown[]) => {
  const path = args[4] as string;
  asked.push(path);
  return files[path] ?? null;
};
mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({ prisma: {} }));
mock.module("@/lib/github", () => ({ getFileContent }));
mock.module("@/lib/bitbucket", () => ({ getFileContent: async () => null }));
mock.module("@/lib/forgejo", () => ({ getFileContent: async () => null }));
mock.module("@/lib/ai-router", () => ({ createAiMessage: async () => { throw new Error("not used"); } }));
mock.module("@/lib/ai-usage", () => ({ logAiUsage: async () => {} }));

const { fetchRepoConfigFile } = await import("@/lib/repo-config");
const read = async (present: Record<string, string>, candidates?: string[]) => {
  files = present; asked = [];
  const found = await fetchRepoConfigFile({ provider: "github", installationId: 1, organizationId: "org", owner: "acme", repo: "app", branch: "main", candidates });
  return { source: found?.source ?? null, asked };
};

// A repository that never renamed its file keeps its rules, on the default list and on a list saved before the rename.
assert.deepEqual(await read({ ".octopus.md": "- old rules" }), { source: ".octopus.md", asked: [".mergwell.md", ".mergewell.md", ".octopus.md"] });
assert.deepEqual((await read({ ".octopus.md": "- old rules", "AGENTS.md": "- agents" }, [".octopus.md", "AGENTS.md", "CLAUDE.md"])).source, ".octopus.md");
// The new name wins over the earlier one, and the misspelling is read too.
assert.deepEqual(await read({ ".mergwell.md": "- new rules", ".octopus.md": "- old rules" }), { source: ".mergwell.md", asked: [".mergwell.md"] });
assert.deepEqual((await read({ ".mergewell.md": "- misspelt", ".octopus.md": "- old rules" })).source, ".mergewell.md");
// An empty new file does not hide the earlier one.
assert.deepEqual((await read({ ".mergwell.md": "  \n", ".octopus.md": "- old rules" })).source, ".octopus.md");
// The configured order still decides between different entries.
assert.deepEqual((await read({ ".octopus.md": "- old rules", "AGENTS.md": "- agents" }, ["AGENTS.md", ".octopus.md"])).source, "AGENTS.md");
// A list without the entry never reads any of its names.
assert.deepEqual(await read({ ".mergwell.md": "- new rules" }, ["AGENTS.md"]), { source: null, asked: ["AGENTS.md"] });
