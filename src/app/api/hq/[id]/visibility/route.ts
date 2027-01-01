import { requireRole } from "@/server/authz";
import { getDb } from "@/server/db/client";
import { readJson } from "@/server/lib/route";
import { respond } from "@/server/lib/result";
import { ADMIN_ONLY } from "@/server/roles";
import { reclassifyHq } from "@/server/services/hq";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireRole(ADMIN_ONLY);
  if (!guard.ok) return guard.response;
  const { id } = await context.params;
  const response = respond(await reclassifyHq(getDb(), guard.user, id, await readJson(request)));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
