import { requireRole } from "@/server/authz";
import { getDb } from "@/server/db/client";
import { readJson } from "@/server/lib/route";
import { fail, respond } from "@/server/lib/result";
import { ADMIN_ONLY } from "@/server/roles";
import { importHq } from "@/server/services/hq";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const guard = await requireRole(ADMIN_ONLY);
  if (!guard.ok) return guard.response;
  // Limit unusually large bodies before validation; never echo uploaded private data in a response.
  const limit = 4 * 1024 * 1024;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > limit) return respond(fail("VALIDATION", "Import exceeds 4 MB. Split into smaller batches."));
  const raw = await readJson(request);
  if (JSON.stringify(raw ?? null).length > limit) return respond(fail("VALIDATION", "Import exceeds 4 MB. Split into smaller batches."));
  const result = await importHq(getDb(), guard.user, raw);
  const response = respond(result);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
