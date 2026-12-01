import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { setMeetingLead } from "@/server/services/interactions";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; meetingId: string }> };

/** Body: { dealId: string | null } ties the meeting to a lead of this client, or detaches it. */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const guard = await requireStaff();
  if (!guard.ok) {
    return guard.response;
  }

  const { id, meetingId } = await context.params;
  return respond(await setMeetingLead(getDb(), toContext(guard.user), id, meetingId, await readJson(request)));
}
