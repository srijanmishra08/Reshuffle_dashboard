import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { retriageRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
// Calls the AI model.
export const maxDuration = 60;

// Team. Runs AI triage again (for example after typing a voice note transcript).
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await retriageRequest(getDb(), guard.user, id));
}
