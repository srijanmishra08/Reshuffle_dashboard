import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { countOpenRequests, listRequests } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// staff: the request desk. ?status=OPEN|ALL|<status>&type=&companyId=&q=
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const db = getDb();
  const ctx = toContext(guard.user);
  const result = await listRequests(db, ctx, Object.fromEntries(request.nextUrl.searchParams.entries()));
  if (!result.ok) return respond(result);
  return NextResponse.json({ data: { rows: result.data, counts: await countOpenRequests(db, ctx.orgId) } });
}
