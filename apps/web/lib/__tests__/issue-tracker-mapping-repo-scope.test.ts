import { beforeEach, describe, expect, it, mock } from "bun:test";

// The Linear/Jira "create issue" dialogs save a repository -> team/project
// mapping. The repository must belong to the caller's current organization.
const ORG = "org-own";
let upserts: string[];

const prisma = {
  organizationMember: { findFirst: mock(() => Promise.resolve({ id: "m1", role: "member", scopes: [] })) },
  repository: {
    findFirst: mock((args: { where: { id: string; organizationId: string } }) =>
      Promise.resolve(args.where.id === "repo-own" && args.where.organizationId === ORG ? { id: "repo-own" } : null),
    ),
  },
  linearIntegration: { findUnique: mock(() => Promise.resolve({ id: "lin1" })) },
  jiraIntegration: { findUnique: mock(() => Promise.resolve({ id: "jira1" })) },
  linearTeamMapping: { upsert: mock(() => (upserts.push("linear"), Promise.resolve({}))) },
  jiraProjectMapping: { upsert: mock(() => (upserts.push("jira"), Promise.resolve({}))) },
};

mock.module("@octopus/db", () => ({ prisma }));
mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: (n: string) => (n === "current_org_id" ? { value: ORG } : undefined) }),
}));
mock.module("next/navigation", () => ({ redirect: () => {} }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: () => Promise.resolve({ user: { id: "u1" } }) } },
}));
mock.module("@/lib/audit", () => ({ writeAuditLog: () => Promise.resolve() }));

const { saveLinearTeamMapping } = await import("@/app/(app)/settings/integrations/linear-task-action");
const { saveJiraProjectMapping } = await import("@/app/(app)/settings/integrations/jira-task-action");

beforeEach(() => {
  upserts = [];
});

describe("issue tracker mapping repository scope", () => {
  it("Linear: refuses a repository outside the current organization", async () => {
    const res = await saveLinearTeamMapping("repo-other", "t1", "Team", "TM");
    expect(res.error).toBe("Repository not found.");
    expect(upserts).toEqual([]);
  });

  it("Jira: refuses a repository outside the current organization", async () => {
    const res = await saveJiraProjectMapping("repo-other", "p1", "PK", "Proj", "it1", "Bug");
    expect(res.error).toBe("Repository not found.");
    expect(upserts).toEqual([]);
  });

  it("a plain member still saves a mapping for their own organization's repository", async () => {
    expect((await saveLinearTeamMapping("repo-own", "t1", "Team", "TM")).success).toBe(true);
    expect((await saveJiraProjectMapping("repo-own", "p1", "PK", "Proj", "it1", "Bug")).success).toBe(true);
    expect(upserts).toEqual(["linear", "jira"]);
  });
});
