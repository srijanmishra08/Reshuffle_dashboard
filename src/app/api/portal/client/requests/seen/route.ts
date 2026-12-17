import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { markClientRequestsSeen } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// Clients only: clears the "new update" badge on their own requests.
export async function POST() {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  return respond(await markClientRequestsSeen(getDb(), guard.user));
}
