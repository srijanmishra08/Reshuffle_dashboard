import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { getClientRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// Clients only. The service checks the request belongs to the client's own company.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await getClientRequest(getDb(), guard.user, id));
}
