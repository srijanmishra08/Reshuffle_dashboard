import { NextResponse } from "next/server";
import { respond, type Result } from "@/server/lib/result";

/** A private voice note: audio bytes on success, the usual JSON error otherwise. Never cached. */
export function audioResponse(result: Result<{ bytes: Buffer; mime: string }>): NextResponse {
  if (!result.ok) return respond(result);
  return new NextResponse(new Uint8Array(result.data.bytes), {
    headers: { "Content-Type": result.data.mime, "Cache-Control": "private, no-store", "Content-Disposition": "inline" },
  });
}
