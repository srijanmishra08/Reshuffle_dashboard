import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { freelancerAction } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// freelancer only. Body: { action: "start" } | { action: "resolve", resolution } | { action: "message", body }.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["FREELANCER"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await freelancerAction(getDb(), guard.user, id, await readJson(request)));
}
