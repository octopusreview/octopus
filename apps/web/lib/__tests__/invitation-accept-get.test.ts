import { describe, expect, it, mock } from "bun:test";

let dbWrites = 0;
let rendered: Record<string, string> | undefined;

mock.module("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
mock.module("@/lib/auth", () => ({
  auth: { api: { getSession: () => Promise.resolve({ user: { id: "user_1" } }) } },
}));
const write = () => {
  dbWrites++;
  return Promise.resolve({});
};
mock.module("@octopus/db", () => ({
  prisma: {
    organizationInvitation: {
      findUnique: () =>
        Promise.resolve({
          id: "inv_1", organizationId: "org_1", email: "a@example.com", role: "member",
          status: "pending", expiresAt: new Date(Date.now() + 86_400_000),
        }),
      update: write,
    },
    user: { findUnique: () => Promise.resolve({ email: "a@example.com" }), update: write },
    organizationMember: { findFirst: () => Promise.resolve(null), upsert: write },
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
  },
}));
mock.module("@/lib/email", () => ({ sendEmail: () => Promise.resolve() }));
mock.module("@/lib/email-renderer", () => ({
  renderEmailTemplate: (_name: string, vars: Record<string, string>) => {
    rendered = vars;
    return Promise.resolve({ subject: "s", html: "h" });
  },
}));

const { GET } = await import("@/app/api/invitations/[token]/accept/route");
const { sendInvitationEmail } = await import("@/lib/invitation-email");

describe("invitation accept link", () => {
  it("GET opens the confirm page and does not accept", async () => {
    const res = await GET({} as never, { params: Promise.resolve({ token: "tok" }) });
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/invitation/tok");
    expect(dbWrites).toBe(0);
  });

  it("the email's accept link points at the confirm page", async () => {
    await sendInvitationEmail({ email: "a@example.com", token: "tok", organizationName: "Org", inviterName: "Inv", role: "member" });
    expect(new URL(rendered!.acceptUrl).pathname).toBe("/invitation/tok");
  });
});
