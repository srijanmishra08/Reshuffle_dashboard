import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireSalesAccess } from "@/server/authz";
import { isOwnOnly, roleAllowed, MANAGERS } from "@/server/roles";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { createSalesNode, listSalesNodes } from "@/server/services/sales-nodes";

export const dynamic = "force-dynamic";

/** A salesperson only picks a node by name: no phone numbers, emails or lead counts. */
const option = (n: { id: string; name: string; kind: string; kindLabel: string }) => ({ id: n.id, name: n.name, kind: n.kind, kindLabel: n.kindLabel });

export async function GET(request: NextRequest) {
  const guard = await requireSalesAccess();
  if (!guard.ok) return guard.response;
  const activeOnly = request.nextUrl.searchParams.get("active") === "true";
  const includeMoney = roleAllowed(guard.user.role, MANAGERS);
  const result = await listSalesNodes(getDb(), toContext(guard.user), { includeMoney }, { activeOnly });
  if (result.ok && isOwnOnly(guard.user.role)) return respond({ ok: true as const, data: result.data.map(option) });
  return respond(result);
}

export async function POST(request: NextRequest) {
  const guard = await requireSalesAccess();
  if (!guard.ok) return guard.response;
  const includeMoney = roleAllowed(guard.user.role, MANAGERS);
  let body: unknown = await readJson(request);
  const ownOnly = isOwnOnly(guard.user.role);
  if (ownOnly) {
    // A salesperson may add a name and kind, never link it to a login, freelancer or agency.
    const { name, kind, phone, email } = (body ?? {}) as Record<string, unknown>;
    body = { name, kind, phone, email };
  }
  const result = await createSalesNode(getDb(), toContext(guard.user), { includeMoney }, body);
  if (result.ok && ownOnly) return respond({ ok: true as const, data: option(result.data) }, 201);
  return respond(result, 201);
}
