import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireBilling } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { addEventMoney, getEventMoney } from "@/server/services/events";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** Ticket income, other income, costs and net for one event, with its ledger entries. Admins and managers. */
export async function GET(_request: NextRequest, context: RouteContext) {
  const guard = await requireBilling();
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  return respond(await getEventMoney(getDb(), toContext(guard.user), id));
}

/** Adds a cost (EXPENSE) or other income (INCOME) to the event as a manual ledger entry. */
export async function POST(request: NextRequest, context: RouteContext) {
  const guard = await requireBilling();
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  return respond(await addEventMoney(getDb(), toContext(guard.user), id, await readJson(request)), 201);
}
