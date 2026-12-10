import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { supabaseStorage } from "@/server/lib/storage";
import { runBackup } from "@/server/services/backup";

export const dynamic = "force-dynamic";

function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // Fail closed when the secret is not configured.

  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Saves a gzipped copy of every table to the private `database-backups` bucket and prunes copies older than 30 days. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. */
export async function GET(request: NextRequest) {
  if (!authorised(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const data = await runBackup(getDb(), supabaseStorage);
    return NextResponse.json({ data });
  } catch (err) {
    console.error("backup failed", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Backup failed" }, { status: 500 });
  }
}
