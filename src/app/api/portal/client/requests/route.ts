import { NextRequest, NextResponse, after } from "next/server";
import { getDb } from "@/server/db/client";
import { requireRole } from "@/server/authz";
import { allowRequest } from "@/server/lib/rate-limit";
import { respond } from "@/server/lib/result";
import { readJson } from "@/server/lib/route";
import { supabaseStorage } from "@/server/lib/storage";
import { createClientRequest, listClientRequests, runTriage, type AudioUpload } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// The AI reading runs after the response is sent, inside this route's time limit.
export const maxDuration = 60;

// Clients only: their own company's requests.
export async function GET() {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  return respond(await listClientRequests(getDb(), guard.user));
}

/** A text message (JSON or form) or a voice note (form with an `audio` file and the words the browser heard). */
export async function POST(request: NextRequest) {
  const guard = await requireRole(["CLIENT"]);
  if (!guard.ok) return guard.response;
  const db = getDb();

  let fields: unknown;
  let audio: AudioUpload | null = null;
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "The upload could not be read" }, { status: 400 });
    }
    const text = (key: string) => {
      const v = form.get(key);
      return typeof v === "string" ? v : undefined;
    };
    fields = { body: text("body"), transcript: text("transcript"), projectId: text("projectId"), audioSeconds: text("audioSeconds") || undefined };
    const file = form.get("audio");
    if (file && typeof file !== "string") audio = { bytes: Buffer.from(await file.arrayBuffer()), type: file.type };
  } else {
    fields = await readJson(request);
  }

  if (!(await allowRequest(db, `client-request:${guard.user.id}`, { limit: 30, windowSeconds: 3600 }))) {
    return NextResponse.json({ error: "Too many requests in an hour. Please wait a little." }, { status: 429 });
  }

  const result = await createClientRequest(db, guard.user, fields, audio, supabaseStorage);
  if (result.ok) {
    const { orgId } = guard.user;
    const id = result.data.id;
    after(async () => {
      await runTriage(getDb(), orgId, id);
    });
  }
  return respond(result, 201);
}
