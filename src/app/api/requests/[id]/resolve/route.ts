import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { resolveRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// Team. Body: { resolution }, shown to the client and emailed when Gmail is connected.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await resolveRequest(getDb(), guard.user, id, await readJson(request)));
}
