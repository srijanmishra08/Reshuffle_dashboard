import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireSalesAccess } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { createContact, listContacts } from "@/server/services/contacts";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const guard = await requireSalesAccess();
  if (!guard.ok) {
    return guard.response;
  }

  const { id } = await context.params;
  return respond(await listContacts(getDb(), toContext(guard.user), id));
}

export async function POST(request: NextRequest, context: RouteContext) {
  const guard = await requireSalesAccess();
  if (!guard.ok) {
    return guard.response;
  }

  const { id } = await context.params;
  return respond(await createContact(getDb(), toContext(guard.user), id, await readJson(request)), 201);
}
