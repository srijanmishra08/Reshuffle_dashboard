import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson, toContext } from "@/server/lib/route";
import { addRequestComment } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";

/** `{ body, internal }`. A note that is not internal goes to the client. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await addRequestComment(getDb(), toContext(guard.user), guard.user.name || guard.user.email, id, await readJson(request)), 201);
}
