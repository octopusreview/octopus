import { beforeEach, describe, expect, it, mock } from "bun:test";

// Caller holds only "Manage members"; the target row and invitations are in memory.
let caller: { role: string; scopes: string[] };
let target: { id: string; userId: string; role: string; scopes: string[] };
let writes: unknown[];

mock.module("server-only", () => ({}));
mock.module("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: () => Promise.resolve({ user: { id: "user_caller", email: "c@example.com" } }) } },
}));
mock.module("@/lib/audit", () => ({ writeAuditLog: () => Promise.resolve() }));
mock.module("@/lib/invitation-email", () => ({ sendInvitationEmail: () => Promise.resolve() }));
mock.module("@/lib/email-validator", () => ({
  validateEmailForSignup: () => Promise.resolve({ ok: true }),
  reasonToMessage: () => "bad",
}));
mock.module("@/lib/rate-limit", () => ({
  fixedWindowLimit: () => Promise.resolve({ ok: true }),
  tooManyRequests: () => new Response(null, { status: 429 }),
  INVITE_USER_LIMIT: 1, INVITE_USER_WINDOW_S: 1, INVITE_ORG_LIMIT: 1, INVITE_ORG_WINDOW_S: 1,
  INVITE_ORG_PENDING_CAP: 100,
}));
mock.module("@octopus/db", () => ({
  prisma: {
    organizationMember: {
      findFirst: ({ where }: { where: { id?: string; userId?: string } }) =>
        Promise.resolve(where.id ? target : where.userId === "user_caller" ? caller : null),
      update: ({ data }: { data: unknown }) => {
        writes.push(data);
        return Promise.resolve({ ...target, ...(data as object) });
      },
    },
    user: { findUnique: () => Promise.resolve(null) },
    organization: { findUniqueOrThrow: () => Promise.resolve({ id: "org_1", name: "Org" }) },
    organizationInvitation: {
      findFirst: () => Promise.resolve(null),
      count: () => Promise.resolve(0),
      create: ({ data }: { data: unknown }) => {
        writes.push(data);
        return Promise.resolve({ ...(data as object), token: "t" });
      },
    },
  },
}));

const members = await import("@/app/api/orgs/[orgId]/members/[memberId]/route");
const invitations = await import("@/app/api/orgs/[orgId]/invitations/route");

const params = Promise.resolve({ orgId: "org_1", memberId: "mem_target" });
const patch = (body: unknown) =>
  members.PATCH(new Request("https://app.test", { method: "PATCH", body: JSON.stringify(body) }) as never, { params });
const invite = (role: string) =>
  invitations.POST(
    new Request("https://app.test", { method: "POST", body: JSON.stringify({ email: "new@example.com", role }) }) as never,
    { params: Promise.resolve({ orgId: "org_1" }) },
  );

beforeEach(() => {
  caller = { role: "member", scopes: ["members:manage"] };
  target = { id: "mem_target", userId: "user_target", role: "member", scopes: [] };
  writes = [];
});

describe("member and invitation grants", () => {
  it("a members:manage member cannot invite an admin", async () => {
    expect((await invite("admin")).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("a members:manage member can still invite a member", async () => {
    expect((await invite("member")).status).toBe(201);
  });

  it("an admin can invite an admin", async () => {
    caller = { role: "admin", scopes: [] };
    expect((await invite("admin")).status).toBe(201);
  });

  it("a members:manage member cannot promote to admin", async () => {
    expect((await patch({ role: "admin" })).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("a members:manage member cannot grant a scope they lack", async () => {
    expect((await patch({ scopes: ["billing:manage"] })).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("a members:manage member can grant a scope they hold and keep the target's other scopes", async () => {
    target.scopes = ["billing:manage"];
    expect((await patch({ scopes: ["billing:manage", "members:manage"] })).status).toBe(200);
  });

  it("a members:manage member cannot demote or remove an admin", async () => {
    target.role = "admin";
    expect((await patch({ role: "member" })).status).toBe(403);
    expect((await members.DELETE({} as never, { params })).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("an admin can promote and remove", async () => {
    caller = { role: "admin", scopes: [] };
    expect((await patch({ role: "admin", scopes: ["billing:manage"] })).status).toBe(200);
    target.role = "admin";
    expect((await members.DELETE({} as never, { params })).status).toBe(200);
  });
});
