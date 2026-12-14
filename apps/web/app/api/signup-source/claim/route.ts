import "server-only";
import { auth } from "@/lib/auth";
import { prisma } from "@octopus/db";
import { decodeSource, claimNext } from "@/lib/signup-source";
import { signupSourceEnabled } from "@/lib/signup-source-server";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const next = claimNext(url.searchParams.get("next"));
  const redirect = () => new Response(null, { status: 302, headers: { Location: next, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  try {
    const source = decodeSource(url.searchParams.get("src"));
    if (!source || !signupSourceEnabled(request.headers.get("host"))) return redirect();
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
      (async () => {
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session || expired) return;
        await prisma.$transaction(async tx => {
          const user = await tx.user.findUnique({ where: { id: session.user.id }, select: { createdAt: true } });
          const age = user ? Date.now() - user.createdAt.getTime() : -1;
          if (age < 0 || age > 60 * 60 * 1000) return;
          await tx.signupSource.createMany({ data: [{ userId: session.user.id, ...source }], skipDuplicates: true });
        }, { maxWait: 500, timeout: 800 });
      })(),
      new Promise<void>(resolve => { timer = setTimeout(() => { expired = true; resolve(); }, 1000); }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  } catch { /* Capture must never interrupt authentication. */ }
  return redirect();
}
