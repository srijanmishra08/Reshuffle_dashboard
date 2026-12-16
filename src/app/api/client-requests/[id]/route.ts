import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { getRequestForTeam, updateRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await getRequestForTeam(getDb(), toContext(guard.user), id));
}

/** Correct the AI's reading, move it to a project, or assign it. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await updateRequest(getDb(), toContext(guard.user), guard.user.name || guard.user.email, id, await readJson(request)));
}
