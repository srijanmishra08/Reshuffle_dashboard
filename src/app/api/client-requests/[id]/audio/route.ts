import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { audioResponse } from "@/server/lib/audio-response";
import { toContext } from "@/server/lib/route";
import { getRequestAudio } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// staff: play the client's voice note.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return audioResponse(await getRequestAudio(getDb(), toContext(guard.user), id));
}
