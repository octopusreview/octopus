import "server-only";
import { prisma } from "@octopus/db";
import { createHash } from "crypto";
import {
  ACCOUNT_HOLD_MESSAGE,
  isHeldRiskBand,
  orgHasProductSignal,
} from "@/lib/account-standing";

export async function authenticateApiToken(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }

  const token = authHeader.slice(7);
  if (!token.startsWith("oct_")) {
    return null;
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");

  const apiToken = await prisma.orgApiToken.findUnique({
    where: { tokenHash, deletedAt: null },
    include: {
      organization: true,
      createdBy: true,
      cliUserToken: true,
    },
  });

  if (!apiToken) {
    return null;
  }

  // Check expiration
  if (apiToken.expiresAt && apiToken.expiresAt < new Date()) {
    return null;
  }

  // User-session child tokens also follow parent revocation.
  if (apiToken.cliUserTokenId) {
    const parent = apiToken.cliUserToken;
    if (!parent || parent.deletedAt || parent.expiresAt <= new Date() || parent.userId !== apiToken.createdById) return null;
  }

  // Every token acts as its creator, so it follows the creator's ban and current membership.
  if (apiToken.createdBy.bannedAt) return null;
  const member = await prisma.organizationMember.findFirst({
    where: { organizationId: apiToken.organizationId, userId: apiToken.createdById, deletedAt: null },
    select: { id: true },
  });
  if (!member) return null;

  // Check if org is banned
  if (apiToken.organization.bannedAt || apiToken.organization.deletedAt) {
    return null;
  }

  // Account-standing hold (issue #788): stop tokens already minted by held
  // orgs. Gated here on the org's risk band + missing product signal only
  // (NOT the creator's device fingerprints) — the org row is already loaded,
  // so the common not-held case costs zero extra queries; fingerprints are
  // enforced at mint time via getAccountStanding. Callers must pass this
  // Response through as-is.
  if (
    isHeldRiskBand(apiToken.organization.welcomeRiskScore) &&
    !(await orgHasProductSignal(apiToken.organization))
  ) {
    return Response.json({ error: ACCOUNT_HOLD_MESSAGE }, { status: 403 });
  }

  // Update last used timestamp (fire and forget)
  prisma.orgApiToken.update({
    where: { id: apiToken.id },
    data: { lastUsedAt: new Date() },
  }).catch(() => {});

  return {
    org: apiToken.organization,
    user: apiToken.createdBy,
    token: apiToken,
  };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateApiToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `oct_${hex}`;
}

export function getTokenPrefix(token: string): string {
  return token.slice(0, 8) + "...";
}

// Platform-global service tokens (scoped; see lib/scopes.ts). Distinct `oct_svc_`
// namespace + 32-byte body. The prefix includes a few random chars so tokens are
// distinguishable in the admin list (plain "oct_svc_" would collide).
export function generateServiceToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `oct_svc_${hex}`;
}

export function serviceTokenPrefix(token: string): string {
  return token.slice(0, 16) + "..."; // "oct_svc_" + 8 hex chars
}
