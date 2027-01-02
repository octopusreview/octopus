import { beforeEach, describe, expect, it, mock } from "bun:test";

// A removed member's row, still carrying the extra scopes granted before removal.
type Row = { role: string; scopes: string[]; deletedAt: Date | null };
let row: Row;

mock.module("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: () => Promise.resolve({ user: { id: "user_1" } }) } },
}));
mock.module("@octopus/db", () => ({
  prisma: {
    organizationInvitation: {
      findUnique: () =>
        Promise.resolve({
          id: "inv_1",
          organizationId: "org_1",
          email: "a@example.com",
          role: "member",
          status: "pending",
          expiresAt: new Date(Date.now() + 86_400_000),
        }),
      update: () => Promise.resolve({}),
    },
    user: {
      findUnique: () => Promise.resolve({ email: "a@example.com" }),
      update: () => Promise.resolve({}),
    },
    organizationMember: {
      findFirst: () => Promise.resolve(null),
      // Behaves like Prisma's upsert update branch: only the listed fields change.
      upsert: ({ update }: { update: Partial<Row> }) => {
        row = { ...row, ...update };
        return Promise.resolve(row);
      },
    },
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
  },
}));

const { POST } = await import("@/app/api/invitations/[token]/accept/route");

beforeEach(() => {
  row = { role: "member", scopes: ["members:manage", "billing:manage"], deletedAt: new Date() };
});

describe("POST /api/invitations/:token/accept", () => {
  it("re-activating a removed member drops the scopes held before removal", async () => {
    const res = await POST({} as never, { params: Promise.resolve({ token: "t" }) });
    expect(res.status).toBe(200);
    expect(row.deletedAt).toBeNull();
    expect(row.role).toBe("member");
    expect(row.scopes).toEqual([]);
  });
});
