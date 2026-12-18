import { NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { createClientRequest, listClientRequests, type NewClientRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// AI triage runs before the reply; give it room beyond the default.
export const maxDuration = 60;

// client only: their company's requests.
export async function GET() {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  return respond(await listClientRequests(getDb(), guard.user));
}

/** A typed message as JSON, or a voice note as multipart form data (fields: audio, message, transcript, projectId, audioSeconds). */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  let input: NewClientRequest;
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return respond({ ok: false, code: "VALIDATION", error: "The voice note could not be read. Please try again." });
    }
    const file = form.get("audio");
    const audio = file instanceof Blob && file.size > 0 ? { body: Buffer.from(await file.arrayBuffer()), mime: file.type || "audio/webm" } : null;
    const field = (name: string) => (typeof form.get(name) === "string" ? (form.get(name) as string) : undefined);
    input = { message: field("message"), transcript: field("transcript"), projectId: field("projectId"), audioSeconds: field("audioSeconds"), audio };
  } else {
    const body = ((await readJson(request)) ?? {}) as Record<string, unknown>;
    input = { message: body.message, transcript: body.transcript, projectId: body.projectId };
  }
  return respond(await createClientRequest(getDb(), guard.user, input), 201);
}
