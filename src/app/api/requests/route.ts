import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { listRequests } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// Team: client requests, filtered by ?status=OPEN|ALL|<status>&kind=&companyId=&assignee=me|unassigned&q=
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  return respond(await listRequests(getDb(), toContext(guard.user), Object.fromEntries(request.nextUrl.searchParams)));
}
