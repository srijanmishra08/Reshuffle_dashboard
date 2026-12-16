import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { audioResponse } from "@/server/lib/audio-response";
import { respond } from "@/server/lib/result";
import { getRequestAudio } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const result = await getRequestAudio(getDb(), { orgId: guard.user.orgId }, id);
  return result.ok ? audioResponse(result.data) : respond(result);
}
