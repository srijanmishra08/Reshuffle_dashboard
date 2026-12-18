import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { clientMessage } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// client only. A follow-up message from the client. The service checks the request is their company's.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await clientMessage(getDb(), guard.user, id, await readJson(request)));
}
