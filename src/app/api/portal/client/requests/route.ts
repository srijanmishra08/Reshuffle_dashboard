import { NextRequest, after } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { MAX_AUDIO_BYTES } from "@/lib/schemas/client-requests";
import { fail, respond } from "@/server/lib/result";
import { allowRequest } from "@/server/lib/rate-limit";
import { readJson } from "@/server/lib/route";
import { analyseRequest, createClientRequest, listClientRequests, type AudioUpload } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Room for the AI reading that runs after the response (speech to text plus one model call).
export const maxDuration = 60;

// Clients only: their own company's requests.
export async function GET() {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  return respond(await listClientRequests(getDb(), guard.user));
}

/** A new request: JSON `{ text, projectId }`, or multipart with the same fields plus an `audio` file and `audioSeconds`. */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const db = getDb();

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_AUDIO_BYTES + 256 * 1024) return respond(fail("VALIDATION", "The voice note is too long. Keep it under 5 minutes."));
  if (!(await allowRequest(db, `client-request:${guard.user.id}`, { limit: 30, windowSeconds: 3600 }))) {
    return respond(fail("CONFLICT", "Too many messages in the last hour. Please wait a little and try again."));
  }

  let raw: unknown;
  let audio: AudioUpload | null = null;
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return respond(fail("VALIDATION", "The message could not be read. Try again."));
    }
    const file = form.get("audio");
    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_AUDIO_BYTES) return respond(fail("VALIDATION", "The voice note is too long. Keep it under 5 minutes."));
      audio = { bytes: Buffer.from(await file.arrayBuffer()), mime: file.type || "audio/webm" };
    }
    const field = (name: string) => {
      const v = form.get(name);
      return typeof v === "string" && v !== "" ? v : undefined;
    };
    raw = { text: field("text") ?? "", projectId: field("projectId") ?? null, audioSeconds: field("audioSeconds") ?? null };
  } else {
    raw = await readJson(request);
  }

  const result = await createClientRequest(db, guard.user, raw, audio);
  if (result.ok) {
    const { orgId } = guard.user;
    const id = result.data.id;
    after(async () => {
      try {
        await analyseRequest(getDb(), orgId, id);
      } catch (error) {
        console.error("client request analysis failed", id, error instanceof Error ? error.message : "unknown error");
      }
    });
  }
  return respond(result, 201);
}
