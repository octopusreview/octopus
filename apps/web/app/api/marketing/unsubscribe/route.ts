import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "@octopus/db";
import { verifyMarketingUnsubscribeToken } from "@/lib/marketing-unsubscribe-token";
import { escapeHtml } from "@/lib/html";

export const runtime = "nodejs";

const LOGO_URL = "https://octopus-review.ai/logo.png";
const DEFAULT_APP_URL = "https://octopus-review.ai";
const PAGE_STYLES = `
body { margin: 0; background: #fff; color: #1a1a1a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.6; }
main { max-width: 560px; margin: 0 auto; padding: 40px 20px; }
.logo { display: block; height: 36px; width: auto; margin-bottom: 32px; }
h1 { margin: 0 0 16px; font-size: 24px; font-weight: 600; line-height: 1.3; }
p { margin: 0 0 16px; }
form { margin: 24px 0 0; }
a { color: inherit; text-decoration: underline; }
.button { display: inline-block; border: 0; border-radius: 6px; padding: 12px 24px; background: #000; color: #fff; font-family: inherit; font-size: 14px; font-weight: 500; line-height: 1.4; text-decoration: none; cursor: pointer; }
.button:focus-visible, a:focus-visible { outline: 2px solid #1a1a1a; outline-offset: 3px; }
`;
const STYLE_HASH = createHash("sha256").update(PAGE_STYLES).digest("base64");

function appUrl(): string {
  try {
    const url = new URL(process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_URL);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch { /* Invalid configuration must not prevent unsubscribing. */ }
  return DEFAULT_APP_URL;
}

function page(body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Email preferences</title><style>${PAGE_STYLES}</style></head><body><main><img class="logo" src="${LOGO_URL}" alt="Octopus" height="36">${body}</main></body></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'sha256-${STYLE_HASH}'; img-src ${LOGO_URL}`,
    },
  });
}

function tokenFrom(request: Request) {
  return new URL(request.url).searchParams.get("token") ?? "";
}

export async function GET(request: Request): Promise<Response> {
  const token = verifyMarketingUnsubscribeToken(tokenFrom(request));
  if (!token.ok) {
    return page("<p>This unsubscribe link is invalid.</p>", 400);
  }
  try {
    const send = await prisma.reminderSend.findFirst({
      where: { id: token.sendId, userId: token.userId }, select: { id: true },
    });
    if (!send) return page("<p>This unsubscribe link is invalid.</p>", 400);
  } catch {
    return page("<p>Please try again later.</p>", 503);
  }
  // No action attribute: submit to the same signed URL without reflecting it in HTML.
  return page(`<h1>Unsubscribe from Octopus tips and reminders</h1><p>You'll stop receiving product tips and reminder emails from Octopus. Emails about your account and your reviews aren't affected.</p><form method="post"><button class="button" type="submit">Unsubscribe</button></form>`);
}

export async function POST(request: Request): Promise<Response> {
  const token = verifyMarketingUnsubscribeToken(tokenFrom(request));
  if (!token.ok) return page("<p>This unsubscribe link is invalid.</p>", 400);
  try {
    const valid = await prisma.$transaction(async tx => {
      const send = await tx.reminderSend.findFirst({
        where: { id: token.sendId, userId: token.userId },
        select: { id: true },
      });
      if (!send) return false;
      const user = await tx.user.updateMany({
        where: { id: token.userId, marketingEmailsEnabled: true },
        data: { marketingEmailsEnabled: false },
      });
      // Missing/deleted users must not manufacture unsubscribe observations.
      if (!user.count && !await tx.user.findUnique({ where: { id: token.userId }, select: { id: true } })) return false;
      await tx.reminderSend.updateMany({
        where: { id: token.sendId, userId: token.userId, unsubscribedAt: null },
        data: { unsubscribedAt: new Date() },
      });
      return true;
    });
    const base = escapeHtml(appUrl());
    return valid ? page(`<h1>You're unsubscribed</h1><p>You won't receive Octopus tips and reminder emails anymore. Changed your mind? Turn Product Updates back on in your <a href="${base}/settings/notifications">notification settings</a>.</p><a class="button" href="${base}">Back to Octopus</a>`)
      : page("<p>This unsubscribe link is invalid.</p>", 400);
  } catch {
    return page("<p>Please try again later.</p>", 503);
  }
}
