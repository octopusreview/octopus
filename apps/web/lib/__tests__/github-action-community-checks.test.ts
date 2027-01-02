import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";
import { toBaseSlug } from "../slug";

describe("GitHub Action community mode checks", () => {
  for (const scenario of ["github-facts", "head-moved", "pr-closed", "no-head", "slug-taken", "daily-cap-all-owners", "secret-wrong", "secret-right"]) {
    it(scenario, async () => {
      const child = Bun.spawn([process.execPath, fileURLToPath(new URL("./fixtures/github-action-community-checks.ts", import.meta.url)), scenario], {
        cwd: process.cwd(), stdout: "pipe", stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(code, `${stdout}\n${stderr}`).toBe(0);
    });
  }

  it("keeps organizations created in the app out of the community- slug space", () => {
    for (const name of ["Community", "Community X", "  community-x", "COMMUNITY tools"]) {
      expect(toBaseSlug(name).startsWith("community")).toBe(false);
    }
    expect(toBaseSlug("Communityx Labs")).toBe("communityx-labs");
    expect(toBaseSlug("Acme Community")).toBe("acme-community");
  });
});
