import { NextResponse } from "next/server";
import { respond, type Result } from "@/server/lib/result";

/** Voice note bytes on success, the usual JSON error mapping otherwise. Never cached: access is checked on every play. */
export function audioResponse(result: Result<{ body: Buffer; mime: string }>): NextResponse {
  if (!result.ok) return respond(result);
  return new NextResponse(new Uint8Array(result.data.body), {
    headers: { "Content-Type": result.data.mime, "Content-Length": String(result.data.body.length), "Cache-Control": "private, no-store" },
  });
}
