import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { listRequestsForTeam } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// The team's queue of client requests. `status` (default OPEN), `kind`, `companyId`, `q`.
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const query = Object.fromEntries([...request.nextUrl.searchParams.entries()].filter(([, v]) => v !== ""));
  return respond(await listRequestsForTeam(getDb(), toContext(guard.user), query));
}
