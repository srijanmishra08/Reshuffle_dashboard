import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireSalesAccess } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { createDeal, listDeals } from "@/server/services/deals";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await requireSalesAccess();
  if (!guard.ok) return guard.response;
  const query = Object.fromEntries(request.nextUrl.searchParams);
  return respond(await listDeals(getDb(), toContext(guard.user), query));
}

export async function POST(request: NextRequest) {
  const guard = await requireSalesAccess();
  if (!guard.ok) return guard.response;
  return respond(await createDeal(getDb(), toContext(guard.user), await readJson(request)), 201);
}
