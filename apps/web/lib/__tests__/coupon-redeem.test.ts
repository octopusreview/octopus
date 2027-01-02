import { describe, it, expect, mock, beforeEach } from "bun:test";

mock.module("server-only", () => ({}));

// Redemption attempts are rate limited per user, and the max-redemptions check holds under parallel requests.
let limited = false;
let redemptions: Array<{ organizationId: string; redeemedById: string }> = [];
let couponLookups = 0;
const currentUser = "user_1";
let couponLock: Promise<void> = Promise.resolve();
const coupon = { id: "cpn_1", code: "WELCOME", creditAmount: 5, maxRedemptions: 1, expiresAt: null };

mock.module("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: `org_of_${currentUser}` }) }) }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("@/lib/auth", () => ({ auth: { api: { getSession: async () => ({ user: { id: currentUser, email: `${currentUser}@example.test` } }) } } }));
mock.module("@/lib/credits", () => ({ addCredits: async () => {} }));
mock.module("@/lib/audit", () => ({ writeAuditLog: async () => {} }));
mock.module("@/lib/account-standing", () => ({ canRedeemCoupon: async () => true, COUPON_HOLD_MESSAGE: "hold" }));
mock.module("@/lib/rate-limit", () => ({ fixedWindowLimit: async () => ({ ok: !limited, remaining: 0, retryAfterSeconds: 60 }) }));

const tick = () => new Promise((r) => setTimeout(r, 5));
const prisma = {
  organizationMember: { findFirst: async () => ({ id: "m" }) },
  coupon: { findFirst: async () => { couponLookups++; return { ...coupon, _count: { select: 0, redemptions: redemptions.length } }; } },
  couponRedemption: { findUnique: async () => null },
  // Each transaction holds the coupon row lock (when taken) until it commits, like Postgres FOR UPDATE.
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    let release: () => void = () => {};
    const tx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        if (!strings.join("?").includes("FOR UPDATE")) return [];
        const previous = couponLock;
        couponLock = new Promise<void>((r) => { release = r; });
        await previous;
        return [{ id: coupon.id }];
      },
      couponRedemption: {
        count: async () => { const n = redemptions.length; await tick(); return n; },
        create: async ({ data }: { data: { organizationId: string; redeemedById: string } }) => { await tick(); redemptions.push(data); },
      },
    };
    try { return await fn(tx); } finally { release(); }
  },
};
mock.module("@octopus/db", () => ({ prisma }));

const { redeemCoupon } = await import("@/app/(app)/coupon/actions");

beforeEach(() => { limited = false; redemptions = []; couponLookups = 0; couponLock = Promise.resolve(); });

describe("redeemCoupon", () => {
  it("refuses an attempt over the rate limit before looking up the code", async () => {
    limited = true;
    const r = await redeemCoupon("welcome");
    expect(r.error).toMatch(/Too many/);
    expect(couponLookups).toBe(0);
  });

  it("never lets parallel redemptions exceed maxRedemptions", async () => {
    // The per-(coupon, org/user) unique keys are not modelled here; only the shared count is raced.
    const results = await Promise.all([1, 2, 3].map(() => redeemCoupon("welcome")));
    expect(redemptions).toHaveLength(1);
    expect(results.filter((r) => r.success)).toHaveLength(1);
  });
});
