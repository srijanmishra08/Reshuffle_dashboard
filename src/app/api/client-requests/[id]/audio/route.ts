import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { supabaseStorage } from "@/server/lib/storage";
import { requestAudio } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The client's voice note, for the team to play. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const result = await requestAudio(getDb(), toContext(guard.user), id, supabaseStorage);
  if (!result.ok) return respond(result);
  return new NextResponse(new Uint8Array(result.data.bytes), {
    headers: { "Content-Type": result.data.type, "Cache-Control": "private, no-store", "Content-Disposition": "inline" },
  });
}
