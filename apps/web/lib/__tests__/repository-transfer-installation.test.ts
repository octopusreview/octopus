import { expect, it, mock } from "bun:test";

// Repository connected through the sender org's installation 111.
const repository = {
  id: "repo_1", provider: "github", fullName: "sender/repo", organizationId: "org_1", indexStatus: "indexed",
  installationId: 111 as number | null,
  organization: { id: "org_1", name: "Sender", members: [{ role: "owner", scopes: [] }] },
};

mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({ headers: async () => new Headers() }));
mock.module("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: "user_1" } }) } } }));
mock.module("@/lib/pubby", () => ({ pubby: { trigger: () => {} }, PUBBY_ENABLED: false }));
const update = ({ data }: { data: Record<string, unknown> }) => {
  Object.assign(repository, data);
  return Promise.resolve(repository);
};
const tx = {
  $queryRaw: (strings: TemplateStringsArray) => {
    const sql = strings.join("?");
    if (sql.includes("FROM repositories")) return Promise.resolve([{ organizationId: "org_1", provider: "github", indexStatus: "indexed" }]);
    if (sql.includes("FROM organization_members")) {
      return Promise.resolve([
        { organizationId: "org_1", role: "owner", scopes: [] },
        { organizationId: "org_2", role: "member", scopes: [] },
      ]);
    }
    return Promise.resolve([{ id: "org_2" }]);
  },
  repository: { update },
};
mock.module("@octopus/db", () => ({
  prisma: {
    repository: { findUnique: async () => ({ ...repository }), update },
    organizationMember: { findFirst: async () => ({ role: "member", organization: { name: "Target" } }) },
    $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
  },
}));

const { transferRepository } = await import("@/app/(app)/repositories/actions");

it("a transferred repository no longer carries the sender's installation", async () => {
  expect(await transferRepository("repo_1", "org_2")).toEqual({ success: true });
  expect(repository.organizationId).toBe("org_2");
  expect(repository.installationId).toBeNull();
});
