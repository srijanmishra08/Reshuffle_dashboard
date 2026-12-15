import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { getRequest, updateRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await getRequest(getDb(), toContext(guard.user), id));
}

/** Change status, type, priority, title, summary, assignee or project, with an optional note to the client. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await updateRequest(getDb(), toContext(guard.user), guard.user.name, id, await readJson(request)));
}
