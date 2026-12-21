import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { resolveTicket } from "@/server/services/support";

export const dynamic = "force-dynamic";

/** Resolves the request with a note for the client, and emails the client when Gmail is connected. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await resolveTicket(getDb(), toContext(guard.user), guard.user.name, id, await readJson(request)));
}
