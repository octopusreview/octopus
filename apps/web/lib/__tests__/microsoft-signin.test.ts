import { describe, expect, test } from "bun:test";
import { microsoft } from "better-auth/social-providers";
import { microsoftUserInfo, resolveMicrosoftEmail } from "../microsoft-signin";

const victim = "owner@victim.example";

describe("Microsoft sign-in: whose address is it", () => {
  test("shared tenant: an email claim alone is not proof", () => {
    const r = resolveMicrosoftEmail({ tenantId: "common", claims: { email: victim } });
    expect(r).toEqual({ email: victim, verified: false, mustAlreadyExist: true });
  });

  test("shared tenant: email_verified from the token is ignored", () => {
    const r = resolveMicrosoftEmail({
      tenantId: "common",
      claims: { email: victim, email_verified: true } as never,
    });
    expect(r?.verified).toBe(false);
  });

  test("shared tenant: the Graph mailbox field is not proof", () => {
    const r = resolveMicrosoftEmail({ tenantId: "organizations", claims: {}, graphMail: victim });
    expect(r).toEqual({ email: victim, verified: false, mustAlreadyExist: true });
  });

  test("shared tenant: the login name is not proof", () => {
    const r = resolveMicrosoftEmail({ tenantId: "consumers", claims: { preferred_username: victim } });
    expect(r).toEqual({ email: victim, verified: false, mustAlreadyExist: true });
  });

  test("shared tenant: xms_edov with an email claim is proof", () => {
    for (const xms_edov of [true, "true", 1, "1"]) {
      const r = resolveMicrosoftEmail({ tenantId: "Common", claims: { email: victim, xms_edov } });
      expect(r).toEqual({ email: victim, verified: true, mustAlreadyExist: false });
    }
  });

  test("shared tenant: xms_edov without an email claim proves nothing about Graph mail", () => {
    const r = resolveMicrosoftEmail({ tenantId: "common", claims: { xms_edov: true }, graphMail: victim });
    expect(r?.verified).toBe(false);
    expect(r?.mustAlreadyExist).toBe(true);
  });

  test("shared tenant: a false xms_edov is not proof", () => {
    for (const xms_edov of [false, "false", 0, "0", null, "yes"]) {
      const r = resolveMicrosoftEmail({ tenantId: "common", claims: { email: victim, xms_edov } });
      expect(r?.verified).toBe(false);
    }
  });

  test("one named tenant: the operator's own directory is trusted as before", () => {
    const tenantId = "3f2c1b9e-0000-4000-8000-000000000001";
    expect(resolveMicrosoftEmail({ tenantId, claims: { email: victim } })).toEqual({
      email: victim, verified: true, mustAlreadyExist: false,
    });
    expect(resolveMicrosoftEmail({ tenantId, claims: {}, graphMail: victim })).toEqual({
      email: victim, verified: true, mustAlreadyExist: false,
    });
    // A login name that is not a mailbox still signs in, unverified, as before.
    expect(resolveMicrosoftEmail({ tenantId, claims: { upn: "a@corp.example" } })).toEqual({
      email: "a@corp.example", verified: false, mustAlreadyExist: false,
    });
  });

  test("no address at all: no sign-in", () => {
    expect(resolveMicrosoftEmail({ tenantId: "common", claims: {} })).toBeNull();
    expect(resolveMicrosoftEmail({ tenantId: "common", claims: { email: "" } })).toBeNull();
  });
});

describe("Microsoft sign-in: refusing a stranger's claim", () => {
  const idToken = (claims: Record<string, unknown>) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  const deps = (exists: boolean) => ({ tenantId: "common", loginExists: async () => exists });

  test("unverified address with no Microsoft login here: refused", async () => {
    const info = await microsoftUserInfo({ idToken: idToken({ sub: "legacy-attacker", oid: "attacker", email: victim }) }, deps(false));
    expect(info).toBeNull();
  });

  test("unverified address on a Microsoft login that already exists: signs in, never verified", async () => {
    const info = await microsoftUserInfo({ idToken: idToken({ sub: "legacy-known", oid: "known", email: victim }) }, deps(true));
    expect(info?.user).not.toHaveProperty("id");
    expect(info?.data.oid).toBe("known");
    expect(info?.user).toMatchObject({ email: victim, emailVerified: false });
  });

  test("missing Microsoft object ID is refused even if the old subject is present", async () => {
    for (const oid of [undefined, null, "", "  ", 42]) {
      const info = await microsoftUserInfo(
        { idToken: idToken({ sub: "legacy", oid, email: victim, xms_edov: true }) },
        deps(true),
      );
      expect(info).toBeNull();
    }
  });

  test("the lookup and the Better Auth provider use the same Microsoft object ID", async () => {
    const provider = microsoft({ clientId: "test", clientSecret: "test" });
    const lookedUp: string[] = [];
    const info = await microsoftUserInfo(
      { idToken: idToken({ sub: "legacy", oid: "directory", email: victim }) },
      { tenantId: "common", loginExists: async (id) => (lookedUp.push(id), true) },
    );
    expect(info).not.toBeNull();
    const key = await provider.accountSubject({ tokens: {}, profile: info!.data });
    expect(key).toBe("directory");
    expect(lookedUp).toEqual([key]);
  });

  test("the existing-login check uses the directory object ID", async () => {
    const asked: string[] = [];
    await microsoftUserInfo(
      { idToken: idToken({ sub: "legacy-attacker", oid: "attacker", email: victim }) },
      { tenantId: "common", loginExists: async (id) => (asked.push(id), false) },
    );
    expect(asked).toEqual(["attacker"]);
  });

  test("owner-verified address: new sign-in allowed and verified", async () => {
    const info = await microsoftUserInfo(
      { idToken: idToken({ sub: "legacy-new", oid: "new", email: victim, xms_edov: true, name: "N" }) },
      deps(false),
    );
    expect(info?.user).not.toHaveProperty("id");
    expect(info?.data.oid).toBe("new");
    expect(info?.user).toMatchObject({ email: victim, emailVerified: true });
  });

  test("a mailbox read from Graph is not proof either", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ mail: victim })) as unknown as typeof fetch;
    try {
      const info = await microsoftUserInfo({ idToken: idToken({ sub: "attacker" }), accessToken: "t" }, deps(false));
      expect(info).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
