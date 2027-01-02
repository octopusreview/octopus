/**
 * How magic-link tokens are kept in the verification table.
 *
 * "hashed" is required, not a preference: with the default ("plain") an OAuth
 * sign-in state value is accepted as a magic-link token, which lets anyone who
 * knows an email address sign in as that user (GHSA-965c-763c-88jm, fixed in
 * better-auth 1.7.7). Do not set a global `verification.storeIdentifier`
 * alongside it: hashing both brings the problem back.
 */
export const MAGIC_LINK_STORE_TOKEN = "hashed" as const;
