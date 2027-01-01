import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireSalesAccess } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { listFollowUpDesk, recordFollowUp } from "@/server/services/follow-ups";

export const dynamic = "force-dynamic";

/** The follow-up desk: open leads with their contacts, next dates and waiting emails. */
export async function GET() {
  const guard = await requireSalesAccess();
  if (!guard.ok) return guard.response;
  return respond(await listFollowUpDesk(getDb(), toContext(guard.user)));
}

/** Record a follow-up; optionally set the next date and send or schedule an email to the client. */
export async function POST(request: NextRequest) {
  const guard = await requireSalesAccess();
  if (!guard.ok) return guard.response;
  return respond(await recordFollowUp(getDb(), toContext(guard.user), await readJson(request)), 201);
}
