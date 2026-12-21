import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { addTeamUpdate } from "@/server/services/support";

export const dynamic = "force-dynamic";

/** A reply to the client, or an internal note with `internal: true`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await addTeamUpdate(getDb(), toContext(guard.user), guard.user.name, id, await readJson(request)), 201);
}
