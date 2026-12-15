import { NextResponse } from "next/server";
import type { Result } from "@/server/lib/result";
import { respond } from "@/server/lib/result";

/** Sends a stored voice note to the browser, privately and uncached. Errors use the usual JSON shape. */
export function audioResponse(result: Result<{ bytes: Buffer; mime: string }>): NextResponse {
  if (!result.ok) return respond(result);
  return new NextResponse(new Uint8Array(result.data.bytes), {
    status: 200,
    headers: {
      "content-type": result.data.mime,
      "content-length": String(result.data.bytes.length),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
