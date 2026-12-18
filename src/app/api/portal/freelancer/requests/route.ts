import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { listFreelancerRequests } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// freelancer only: the client requests assigned to them.
export async function GET() {
  const guard = await requireRole(["FREELANCER"]);
  if (!guard.ok) return guard.response;
  return respond(await listFreelancerRequests(getDb(), guard.user));
}
