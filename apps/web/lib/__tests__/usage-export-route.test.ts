import { describe, it, expect, mock, beforeEach } from "bun:test";
import { NextRequest } from "next/server";

let session: { user: { id: string } } | null = { user: { id: "user-1" } };
let memberFound = true;
const findMemberCalls: unknown[] = [];
const findManyCalls: Array<{ cursor?: { id: string }; skip?: number; take?: number }> = [];
let batches: Array<Array<Record<string, unknown>>> = [];

mock.module("next/headers", () => ({ headers: async () => new Headers() }));
mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: async () => session } },
}));
mock.module("@octopus/db", () => ({
  prisma: {
    organizationMember: {
      findFirst: async (args: unknown) => {
        findMemberCalls.push(args);
        return memberFound ? { id: "m-1" } : null;
      },
    },
    aiUsage: {
      findMany: async (args: { cursor?: { id: string }; skip?: number; take?: number }) => {
        findManyCalls.push(args);
        return batches[findManyCalls.length - 1] ?? [];
      },
    },
  },
}));

const { GET } = await import("@/app/api/billing/usage-export/route");

function makeRows(prefix: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(4, "0")}`,
    createdAt: new Date("2026-01-15T10:00:00.000Z"),
    operation: "review",
    model: "claude-sonnet-4-20250514",
    provider: "anthropic",
    inputTokens: 10,
    outputTokens: 5,
    chargedCostUsd: 0.001,
  }));
}

function request(query: string) {
  return new NextRequest(`http://localhost/api/billing/usage-export?${query}`);
}

const VALID = "organizationId=org-1&from=2026-01-01&to=2026-01-31";

beforeEach(() => {
  session = { user: { id: "user-1" } };
  memberFound = true;
  findMemberCalls.length = 0;
  findManyCalls.length = 0;
  batches = [];
});

describe("GET /api/billing/usage-export", () => {
  it("returns 401 without a session", async () => {
    session = null;
    const res = await GET(request(VALID));
    expect(res.status).toBe(401);
  });

  it("returns 400 for a missing organization or an invalid range", async () => {
    expect((await GET(request("from=2026-01-01&to=2026-01-31"))).status).toBe(400);
    expect((await GET(request("organizationId=org-1&from=2026-02-01&to=2026-01-01"))).status).toBe(400);
  });

  it("returns 404 when the caller is not a member of the organization", async () => {
    memberFound = false;
    const res = await GET(request(VALID));
    expect(res.status).toBe(404);
    expect(findManyCalls.length).toBe(0);
  });

  it("streams the header and every row across the 1,000-row batch boundary", async () => {
    batches = [makeRows("a", 1000), makeRows("b", 3)];
    const res = await GET(request(VALID));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");

    const lines = (await res.text()).trimEnd().split("\n");
    expect(lines[0]).toBe("date,operation,model,provider,input_tokens,output_tokens,cost_usd");
    expect(lines.length).toBe(1 + 1003);

    // Second batch must resume strictly after the last id of the first batch.
    expect(findManyCalls.length).toBe(2);
    expect(findManyCalls[0].cursor).toBeUndefined();
    expect(findManyCalls[1].cursor).toEqual({ id: "a-0999" });
    expect(findManyCalls[1].skip).toBe(1);
  });

  it("does not request a second batch when the first one is short", async () => {
    batches = [makeRows("a", 5)];
    const res = await GET(request(VALID));
    const lines = (await res.text()).trimEnd().split("\n");
    expect(lines.length).toBe(1 + 5);
    expect(findManyCalls.length).toBe(1);
  });
});
