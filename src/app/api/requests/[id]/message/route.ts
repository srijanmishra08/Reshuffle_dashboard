import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { addTeamMessage } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// Team. Body: { body, internal }. Internal notes never reach the client.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await addTeamMessage(getDb(), guard.user, id, await readJson(request)));
}
