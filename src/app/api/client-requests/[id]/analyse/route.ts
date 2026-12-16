import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { analyseRequest, getRequestForTeam } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Runs speech to text and the AI reading again, then returns the request. The team's own edits are kept. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const db = getDb();
  const ctx = toContext(guard.user);
  const result = await analyseRequest(db, ctx.orgId, id);
  if (!result.ok) return respond(result);
  return respond(await getRequestForTeam(db, ctx, id));
}
