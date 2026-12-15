import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { audioResponse } from "@/server/lib/audio-response";
import { getClientRequestAudio } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// client only: the voice note of one of the client's own requests.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return audioResponse(await getClientRequestAudio(getDb(), guard.user, id));
}
