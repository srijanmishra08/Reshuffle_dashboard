import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { audioResponse } from "@/server/lib/audio-response";
import { respond } from "@/server/lib/result";
import { getRequestAudio } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Clients only, and only voice notes of their own company's requests.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const result = await getRequestAudio(getDb(), { orgId: guard.user.orgId, companyId: guard.user.links.companyId }, id);
  return result.ok ? audioResponse(result.data) : respond(result);
}
