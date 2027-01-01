import { requireRole } from "@/server/authz";
import { getDb } from "@/server/db/client";
import { respond } from "@/server/lib/result";
import { HQ_ACCESS } from "@/server/roles";
import { listHq } from "@/server/services/hq";

export const dynamic = "force-dynamic";
export async function GET() {
  const guard = await requireRole(HQ_ACCESS);
  if (!guard.ok) return guard.response;
  const response = respond(await listHq(getDb(), guard.user));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
