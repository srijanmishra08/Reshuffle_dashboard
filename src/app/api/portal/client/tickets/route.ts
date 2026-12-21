import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { respond } from "@/server/lib/result";
import { allowRequest } from "@/server/lib/rate-limit";
import { MAX_AUDIO_BYTES } from "@/lib/schemas/support";
import { createClientTicket, listClientTickets, type VoiceNote } from "@/server/services/support";

export const dynamic = "force-dynamic";
// The AI triage runs while the client waits.
export const maxDuration = 60;

// client only. The service reads only the requests of the client linked to this sign-in.
export async function GET() {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  return respond(await listClientTickets(getDb(), guard.user));
}

/** Multipart form: `message` (text or transcript), optional `projectId`, `audioSeconds` and `audio` (the voice note). */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const db = getDb();
  if (!(await allowRequest(db, `tickets:${guard.user.id}`, { limit: 20, windowSeconds: 60 * 60 }))) {
    return NextResponse.json({ error: "Too many requests in the last hour. Please try again a little later." }, { status: 429 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Send the request as a form" }, { status: 400 });
  }
  const audio = form.get("audio");
  let voice: VoiceNote | null = null;
  if (audio instanceof Blob && audio.size > 0) {
    if (audio.size > MAX_AUDIO_BYTES) return NextResponse.json({ error: "Voice notes can be up to 10 MB (about 5 minutes)" }, { status: 400 });
    voice = { bytes: Buffer.from(await audio.arrayBuffer()), mime: audio.type || "audio/webm" };
  }
  const fields = {
    message: typeof form.get("message") === "string" ? form.get("message") : "",
    projectId: typeof form.get("projectId") === "string" ? form.get("projectId") : null,
    audioSeconds: typeof form.get("audioSeconds") === "string" && form.get("audioSeconds") !== "" ? form.get("audioSeconds") : undefined,
  };
  return respond(await createClientTicket(db, guard.user, fields, voice), 201);
}
