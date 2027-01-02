import { beforeEach, describe, expect, it, mock } from "bun:test";

process.env.BETTER_AUTH_SECRET ??= "test-secret-for-slack-channels-membership";

let currentSession: { user: { id: string } } | null;
let member: { role: string; scopes: string[] } | null;
let integrationLookups: number;

mock.module("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (name === "current_org_id" ? { name, value: "org_1" } : undefined),
    }),
}));

mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: () => Promise.resolve(currentSession) } },
}));

mock.module("@octopus/db", () => ({
  prisma: {
    organizationMember: { findFirst: () => Promise.resolve(member) },
    slackIntegration: {
      findUnique: () => {
        integrationLookups++;
        return Promise.resolve(null);
      },
    },
  },
}));

const { GET } = await import("@/app/api/slack/channels/route");

beforeEach(() => {
  currentSession = { user: { id: "user_1" } };
  member = { role: "owner", scopes: [] };
  integrationLookups = 0;
});

describe("GET /api/slack/channels", () => {
  it("rejects a user who is not a member of the cookie's org", async () => {
    member = null;
    const res = await GET();
    expect(res.status).toBe(403);
    expect(integrationLookups).toBe(0);
  });

  it("rejects a member without integrations:manage", async () => {
    member = { role: "member", scopes: [] };
    const res = await GET();
    expect(res.status).toBe(403);
    expect(integrationLookups).toBe(0);
  });

  it("lets a member with integrations:manage through", async () => {
    const res = await GET();
    expect(res.status).toBe(404); // no integration in the mock
    expect(integrationLookups).toBe(1);
  });
});
