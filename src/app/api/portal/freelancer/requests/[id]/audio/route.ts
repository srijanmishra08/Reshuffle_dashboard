import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { audioResponse } from "@/server/lib/audio-response";
import { getRequestAudio } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// freelancer only. The service checks the request is one this sign-in may hear.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["FREELANCER"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return audioResponse(await getRequestAudio(getDb(), guard.user, id));
}
