import "server-only";
import { prisma } from "@octopus/db";
import { verifyMarketingUnsubscribeToken } from "@/lib/marketing-unsubscribe-token";

export const runtime = "nodejs";

function page(body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Email preferences</title></head><body><main>${body}</main></body></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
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
  return page('<h1>Unsubscribe from marketing emails</h1><form method="post"><button type="submit">Unsubscribe</button></form>');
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
    return valid ? page("<p>You are unsubscribed from marketing emails.</p>")
      : page("<p>This unsubscribe link is invalid.</p>", 400);
  } catch {
    return page("<p>Please try again later.</p>", 503);
  }
}
