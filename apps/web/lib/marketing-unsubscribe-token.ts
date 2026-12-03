import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

type Payload = { version: 1; userId: string; sendId: string; purpose: "marketing_unsubscribe" };

function signingKey(): Buffer {
  const value = process.env.BETTER_AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("Marketing unsubscribe signing is unavailable");
  return createHmac("sha256", value).update("octopus:marketing-unsubscribe:v1").digest();
}

export function signMarketingUnsubscribeToken(userId: string, sendId: string): string {
  const payload: Payload = { version: 1, userId, sendId, purpose: "marketing_unsubscribe" };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", signingKey()).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

export function verifyMarketingUnsubscribeToken(token: string):
  | { ok: true; userId: string; sendId: string }
  | { ok: false } {
  if (token.length > 4096) return { ok: false };
  const parts = token.split(".");
  if (parts.length !== 2 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) return { ok: false };
  const [encoded, signature] = parts;
  try {
    const expected = createHmac("sha256", signingKey()).update(encoded).digest();
    const provided = Buffer.from(signature, "base64url");
    if (provided.toString("base64url") !== signature || provided.length !== expected.length || !timingSafeEqual(provided, expected)) return { ok: false };
    const payload: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { ok: false };
    const p = payload as Record<string, unknown>;
    if (p.version !== 1 || p.purpose !== "marketing_unsubscribe" ||
        typeof p.userId !== "string" || !p.userId || typeof p.sendId !== "string" || !p.sendId) return { ok: false };
    return { ok: true, userId: p.userId, sendId: p.sendId };
  } catch {
    return { ok: false };
  }
}
