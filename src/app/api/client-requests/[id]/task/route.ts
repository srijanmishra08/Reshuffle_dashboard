import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { createTaskFromRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

// staff: put the request on the project's task board, optionally for a freelancer.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await createTaskFromRequest(getDb(), toContext(guard.user), guard.user.name, id, await readJson(request)), 201);
}
