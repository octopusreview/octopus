import { chmod, readFile, writeFile, unlink } from "node:fs/promises";
import { currentBaseUrl } from "./hosting.js";
import { ensureOctopusHome, getCredentialsPath } from "./paths.js";

/**
 * Auth state for the hosted Mergwell API (or a self-hosted instance with the
 * same device-flow endpoints). Stored as a separate file from prefs and BYOK
 * keys so it can be revoked / deleted in isolation.
 *
 * File: ~/.mergwell/credentials, mode 0600.
 */
export type Credentials = {
  /** User login is unbound; org fields stay empty until command-local resolution. */
  kind?: "user";
  /** API base URL — `https://mergwell.ai` for hosted, custom for self-hosted. */
  baseUrl: string;
  /** User-session secret or organisation token; never log this value. */
  token: string;
  /** Empty for user sessions; otherwise the approved or command-selected org. */
  orgId: string;
  orgSlug: string;
  orgName: string;
  /** User identity at the time of approval (display purposes only). */
  userName?: string;
  userEmail?: string;
  /** ISO timestamp of when the token was issued. */
  approvedAt: string;
};

let commandCredentials: Credentials | undefined;
export function setCommandCredentials(value: Credentials): void { commandCredentials = value; }
export function clearCommandCredentials(): void { commandCredentials = undefined; }

export async function loadCredentials(): Promise<Credentials | null> {
  return commandCredentials ?? await loadStoredCredentials();
}

/**
 * Read the saved profile, bypassing command-local organisation credentials.
 * Missing, unreadable, or malformed files return null ("not signed in").
 */
export async function loadStoredCredentials(): Promise<Credentials | null> {
  try {
    const raw = await readFile(getCredentialsPath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (isCredentials(parsed)) return { ...parsed, baseUrl: currentBaseUrl(parsed.baseUrl) };
    return null;
  } catch {
    return null;
  }
}

export async function saveCredentials(c: Credentials): Promise<void> {
  await ensureOctopusHome();
  const p = getCredentialsPath();
  await writeFile(p, JSON.stringify(c, null, 2), { mode: 0o600 });
  // writeFile's `mode` only applies on file CREATION. If the file already
  // exists with looser bits (older build, sync tool, different umask),
  // rewriting leaves the loose bits intact. chmod after the write so the
  // documented 0600 guarantee holds on pre-existing files too.
  await chmod(p, 0o600);
}

/**
 * Remove the credentials file. No-op if absent.
 *
 * We `unlink` rather than truncate so callers using a `stat`-based "is the
 * user signed in?" check see the file actually disappear. `loadCredentials`
 * already tolerates a missing file (returns null), so this is purely a
 * disk-state correctness fix.
 */
export async function clearCredentials(): Promise<void> {
  try {
    await unlink(getCredentialsPath());
  } catch (e) {
    // ENOENT is fine — file already gone is the success state. Anything
    // else (EPERM, EBUSY, file-locked-on-Windows, EROFS) means the token
    // is STILL on disk; the sign-out attempt did not complete. Surface
    // so the caller can warn the user rather than silently claiming
    // success while their credential is still readable.
    if (e instanceof Error && "code" in e && (e as { code: string }).code === "ENOENT") return;
    throw e;
  }
}

function isCredentials(value: unknown): value is Credentials {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.kind === undefined || v.kind === "user") &&
    typeof v.baseUrl === "string" &&
    typeof v.token === "string" &&
    typeof v.orgId === "string" &&
    typeof v.orgSlug === "string" &&
    typeof v.orgName === "string" &&
    typeof v.approvedAt === "string"
  );
}
