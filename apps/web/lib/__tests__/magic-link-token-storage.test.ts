import { expect, test } from "bun:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { magicLink } from "better-auth/plugins";
import { MAGIC_LINK_STORE_TOKEN } from "../auth-token-storage";

// GHSA-965c-763c-88jm: a value stored as-is in the verification table can be
// presented as a magic-link token. With our setting the table must never hold
// the token from the link, and the real link must still sign the user in.
test("magic-link tokens are stored hashed and the emailed link still signs in", async () => {
  const db: Record<string, { identifier?: string }[]> = { user: [], session: [], account: [], verification: [] };
  let sentUrl = "";
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-only-secret-test-only-secret-0001",
    database: memoryAdapter(db),
    plugins: [
      magicLink({
        storeToken: MAGIC_LINK_STORE_TOKEN,
        sendMagicLink: async ({ url }) => {
          sentUrl = url;
        },
      }),
    ],
  });

  await auth.api.signInMagicLink({ body: { email: "reader@example.test" }, headers: new Headers() });
  const token = new URL(sentUrl).searchParams.get("token");
  expect(token).toBeTruthy();
  expect(db.verification.length).toBe(1);
  expect(db.verification.some((row) => row.identifier === token)).toBe(false);

  const response = await auth.handler(new Request(sentUrl));
  expect(response.headers.get("set-cookie") ?? "").toContain("session_token");
  expect(db.session.length).toBe(1);
});
