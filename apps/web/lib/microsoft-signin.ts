// Who owns the address a Microsoft sign-in reports?
//
// In Entra the administrator of a tenant can put any address into the `email`
// claim, the Graph `mail` field and the login name. When the app accepts every
// tenant, that administrator is a stranger, so none of those values prove that
// the person signing in owns the address. Only `xms_edov`, an optional ID-token
// claim sent together with `email`, says Microsoft checked the domain's owner.
// When the operator names one tenant, the directory is their own and is trusted.

const ANY_TENANT = new Set(["common", "organizations", "consumers"]);

export type MicrosoftIdClaims = {
  email?: unknown;
  xms_edov?: unknown;
  preferred_username?: unknown;
  upn?: unknown;
};

export type MicrosoftEmail = {
  email: string;
  /** The address may be matched to an existing user with the same address. */
  verified: boolean;
  /** Not verified on a shared tenant: only a Microsoft login that already exists may use it. */
  mustAlreadyExist: boolean;
};

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function resolveMicrosoftEmail(opts: {
  tenantId: string;
  claims: MicrosoftIdClaims;
  graphMail?: string;
}): MicrosoftEmail | null {
  const { claims } = opts;
  const anyTenant = ANY_TENANT.has(opts.tenantId.toLowerCase());
  const claimEmail = text(claims.email);
  const edov = claims.xms_edov;
  const ownerVerified = edov === true || edov === "true" || edov === 1 || edov === "1";

  const email = claimEmail ?? text(opts.graphMail) ?? text(claims.preferred_username) ?? text(claims.upn);
  if (!email) return null;

  const fromMailbox = !!claimEmail || !!text(opts.graphMail);
  const verified = anyTenant ? !!claimEmail && ownerVerified : fromMailbox;
  return { email, verified, mustAlreadyExist: anyTenant && !verified };
}

type MicrosoftTokens = { idToken?: string; accessToken?: string };

/** better-auth `getUserInfo` for Microsoft. Returns null to refuse the sign-in. */
export async function microsoftUserInfo(
  token: MicrosoftTokens,
  deps: { tenantId: string; loginExists: (accountId: string) => Promise<boolean> },
) {
  if (!token.idToken) return null;
  const parts = token.idToken.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  const payload = JSON.parse(
    Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
  );

  // Better Auth 1.7 keys Microsoft accounts by the directory object ID.
  // Check the same key as the provider. Never fall back to the legacy subject.
  const objectId = text(payload.oid);
  if (!objectId?.trim()) return null;

  // Graph is asked for a mailbox only when the ID token carries no `email` claim
  // (Entra leaves it out unless the optional claim is configured).
  let graphMail: string | undefined;
  if (!payload.email && token.accessToken) {
    try {
      const res = await fetch(
        "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName,id",
        { headers: { Authorization: `Bearer ${token.accessToken}` } },
      );
      if (res.ok) {
        graphMail = ((await res.json()) as { mail?: string }).mail;
      } else {
        console.warn(`[auth] Microsoft Graph /me returned ${res.status}`);
      }
    } catch (e) {
      console.warn("[auth] Microsoft Graph /me fetch failed:", e);
    }
  }

  const resolved = resolveMicrosoftEmail({ tenantId: deps.tenantId, claims: payload, graphMail });
  if (!resolved) return null;
  if (resolved.mustAlreadyExist && !(await deps.loginExists(objectId))) {
    console.warn("[auth] Microsoft sign-in refused: address not verified by Microsoft (xms_edov)");
    return null;
  }

  return {
    user: {
      name: payload.name as string,
      email: resolved.email,
      emailVerified: resolved.verified,
      image: undefined,
    },
    data: payload,
  };
}
