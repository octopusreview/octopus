import { describe, expect, it, mock } from "bun:test";

const rows = [
  { id: "inv_1", email: "a@example.com", role: "admin", status: "pending", token: "secret-token" },
];

mock.module("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: () => Promise.resolve({ user: { id: "user_member" } }) } },
}));
mock.module("@octopus/db", () => ({
  prisma: {
    organizationMember: {
      findFirst: () => Promise.resolve({ role: "member", scopes: [] }),
    },
    organizationInvitation: {
      // Behaves like Prisma's `omit`: leaves out the listed fields.
      findMany: ({ omit }: { omit?: Record<string, boolean> }) =>
        Promise.resolve(
          rows.map((r) =>
            Object.fromEntries(Object.entries(r).filter(([k]) => !omit?.[k])),
          ),
        ),
    },
  },
}));

const { GET } = await import("@/app/api/orgs/[orgId]/invitations/route");

describe("GET /api/orgs/:orgId/invitations", () => {
  it("does not return invitation tokens", async () => {
    const url = new URL("https://app.test/api/orgs/org_1/invitations?status=pending");
    const req = Object.assign(new Request(url), { nextUrl: url }) as never;
    const res = await GET(req, { params: Promise.resolve({ orgId: "org_1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invitations).toHaveLength(1);
    expect(body.invitations[0].email).toBe("a@example.com");
    expect(body.invitations[0]).not.toHaveProperty("token");
  });
});
