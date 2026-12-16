import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { retryStaleAnalyses } from "@/server/services/client-requests";
import { markOverdue } from "@/server/services/invoices";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // Fail closed when the secret is not configured.

  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. */
export async function GET(request: NextRequest) {
  if (!authorised(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getDb();
  const overdueMarked = await markOverdue(db);
  // Client requests whose AI reading never finished (the model or speech to text was down when they arrived).
  const requestsRead = await retryStaleAnalyses(db).catch(() => ({ tried: 0, done: 0 }));
  return NextResponse.json({ data: { overdueMarked, requestsRead } });
}
