import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { listRequests } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const query = Object.fromEntries(request.nextUrl.searchParams.entries());
  return respond(await listRequests(getDb(), toContext(guard.user), query));
}
