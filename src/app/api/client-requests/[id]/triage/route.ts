import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireStaff } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { toContext } from "@/server/lib/route";
import { retriageRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Runs the AI reading again and waits for it. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  return respond(await retriageRequest(getDb(), toContext(guard.user), id));
}
