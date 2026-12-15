import { after, NextRequest, NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { fail, respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { MAX_VOICE_BYTES } from "@/lib/schemas/client-requests";
import { listClientRequests, processRequest, submitClientRequest, type AudioUpload } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
// Transcription and AI triage run after the response, inside this limit.
export const maxDuration = 60;

// client only: the requests of the client's own company.
export async function GET() {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  return respond(await listClientRequests(getDb(), guard.user));
}

const TOO_LONG = "The voice note is too long. Keep it under 3 minutes.";

/** A new request: JSON `{ text, projectId }`, or a form with the same fields plus an `audio` file. */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;

  let fields: unknown;
  let audio: AudioUpload | null = null;
  if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_VOICE_BYTES + 64 * 1024) return respond(fail("VALIDATION", TOO_LONG));
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return respond(fail("VALIDATION", "The message could not be read. Try again."));
    }
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : undefined;
    };
    fields = { text: text("text"), projectId: text("projectId"), browserTranscript: text("browserTranscript"), audioSeconds: text("audioSeconds") || undefined };
    const file = form.get("audio");
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_VOICE_BYTES) return respond(fail("VALIDATION", TOO_LONG));
      audio = { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type || "audio/webm" };
    }
  } else {
    fields = await readJson(request);
  }

  const result = await submitClientRequest(getDb(), guard.user, fields, audio);
  if (!result.ok) return respond(result);

  const { orgId } = guard.user;
  const id = result.data.id;
  after(async () => {
    try {
      await processRequest(getDb(), orgId, id, { notifyTeam: true });
    } catch (error) {
      console.error("Client request processing failed", error instanceof Error ? error.message : error);
    }
  });
  return NextResponse.json({ data: result.data }, { status: 201 });
}
