import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { audioResponse } from "@/server/lib/audio-response";
import { getClientTicketAudio } from "@/server/services/support";

export const dynamic = "force-dynamic";

// client only: the client's own voice note.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return audioResponse(await getClientTicketAudio(getDb(), guard.user, id));
}
