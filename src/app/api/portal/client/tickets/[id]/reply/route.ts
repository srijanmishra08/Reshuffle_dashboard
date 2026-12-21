import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { addClientReply } from "@/server/services/support";

export const dynamic = "force-dynamic";

// client only. The service checks the request belongs to this client.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await addClientReply(getDb(), guard.user, id, await readJson(request)), 201);
}
