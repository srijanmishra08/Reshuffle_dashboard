import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireSalesAccess } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { createInteraction, listInteractions } from "@/server/services/interactions";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const guard = await requireSalesAccess();
  if (!guard.ok) {
    return guard.response;
  }

  const { id } = await context.params;
  return respond(await listInteractions(getDb(), toContext(guard.user), id, request.nextUrl.searchParams.get("dealId")));
}

export async function POST(request: NextRequest, context: RouteContext) {
  const guard = await requireSalesAccess();
  if (!guard.ok) {
    return guard.response;
  }

  const { id } = await context.params;
  return respond(await createInteraction(getDb(), toContext(guard.user), id, await readJson(request)), 201);
}
