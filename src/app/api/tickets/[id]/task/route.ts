import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { createTaskFromTicket } from "@/server/services/support";

export const dynamic = "force-dynamic";

/** Puts the request on its project's task board. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await createTaskFromTicket(getDb(), toContext(guard.user), guard.user.name, id), 201);
}
