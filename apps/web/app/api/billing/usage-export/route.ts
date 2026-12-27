import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@octopus/db";
import {
  USAGE_CSV_HEADER,
  parseUsageDateRange,
  usageCsvLine,
} from "@/lib/ai-usage-csv";

export const runtime = "nodejs";

const BATCH_SIZE = 1000;

/**
 * GET /api/billing/usage-export?organizationId=…&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Streams the org's AI usage rows in the date range (inclusive, UTC) as CSV.
 * Caller must be a member of the organization. Rows are read in batches so
 * large ranges never load fully into memory.
 */
export async function GET(req: NextRequest) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = req.nextUrl;
  const organizationId = searchParams.get("organizationId") ?? "";
  const range = parseUsageDateRange(searchParams.get("from"), searchParams.get("to"));
  if (!organizationId || !range) {
    return NextResponse.json({ error: "Invalid organization or date range" }, { status: 400 });
  }

  const member = await prisma.organizationMember.findFirst({
    where: { organizationId, userId: session.user.id, deletedAt: null },
    select: { id: true },
  });
  if (!member) {
    return NextResponse.json({ error: "Organization not found" }, { status: 404 });
  }

  const where = {
    organizationId,
    createdAt: { gte: range.start, lte: range.end },
  };

  const encoder = new TextEncoder();
  let cursor: string | undefined;
  let headerSent = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!headerSent) {
          controller.enqueue(encoder.encode(USAGE_CSV_HEADER.join(",") + "\n"));
          headerSent = true;
        }
        const rows = await prisma.aiUsage.findMany({
          where,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: BATCH_SIZE,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: {
            createdAt: true,
            operation: true,
            model: true,
            provider: true,
            inputTokens: true,
            outputTokens: true,
            chargedCostUsd: true,
            id: true,
          },
        });
        for (const r of rows) {
          controller.enqueue(encoder.encode(usageCsvLine({
            createdAt: r.createdAt,
            operation: r.operation,
            model: r.model,
            provider: r.provider,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            chargedCostUsd: r.chargedCostUsd,
          })));
        }
        if (rows.length < BATCH_SIZE) {
          controller.close();
        } else {
          cursor = rows[rows.length - 1].id;
        }
      } catch (err) {
        console.error("[billing/usage-export] stream failed:", err);
        controller.error(err);
      }
    },
  });

  const from = searchParams.get("from");
  const to = searchParams.get("to");
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="octopus-usage-${from}_to_${to}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
