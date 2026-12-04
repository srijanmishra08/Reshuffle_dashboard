import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireSalesAccess } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { setInteractionDeal } from "@/server/services/interactions";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; interactionId: string }> };

/** Body: { dealId: string | null } attaches the touch to one of the client's leads, or detaches it. */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const guard = await requireSalesAccess();
  if (!guard.ok) {
    return guard.response;
  }
  const { id, interactionId } = await context.params;
  return respond(await setInteractionDeal(getDb(), toContext(guard.user), id, interactionId, await readJson(request)));
}
