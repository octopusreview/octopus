import { describe, expect, it, mock } from "bun:test";
import crypto from "node:crypto";

const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({ prisma: {} }));
mock.module("@/lib/github-app-config", () => ({
  getGithubAppConfig: async () => ({ appId: "1", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString() }),
}));
const { getCommentReactions } = await import("@/lib/github");

describe("review feedback trust", () => {
  it("counts reactions only from people with access to the repository, one lookup per person", async () => {
    const collaboratorLookups: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/access_tokens")) return Response.json({ token: "test-only-token" });
      if (url.includes("/reactions")) {
        return Response.json([
          { content: "-1", user: { login: "outsider" } },
          { content: "-1", user: { login: "outsider" } },
          { content: "+1", user: { login: "member" } },
          { content: "eyes", user: { login: "stranger" } },
          { content: "-1", user: null },
        ]);
      }
      const login = url.split("/collaborators/")[1];
      collaboratorLookups.push(login);
      return new Response(null, { status: login === "member" ? 204 : 404 });
    }) as typeof fetch;
    try {
      const collaborators = new Map<string, Promise<boolean>>();
      expect(await getCommentReactions(1, "acme", "app", 5, collaborators)).toEqual({ thumbsUp: 1, thumbsDown: 0 });
      expect(await getCommentReactions(1, "acme", "app", 6, collaborators)).toEqual({ thumbsUp: 1, thumbsDown: 0 });
      expect(collaboratorLookups.sort()).toEqual(["member", "outsider"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses only base-ref rules and repository people's feedback in a hosted review", async () => {
    const child = Bun.spawn(["bun", "lib/__tests__/fixtures/review-trust-harness.ts"], {
      cwd: import.meta.dir + "/../..", stdout: "pipe", stderr: "pipe",
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    expect(stdout).toContain("PASS review trusts only repository people and base-ref rules");
  });
});
