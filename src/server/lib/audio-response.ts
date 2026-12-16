import { NextResponse } from "next/server";

/** A stored voice note as a private, uncached response the browser's audio player can play. */
export function audioResponse(audio: { bytes: Buffer; mime: string }): NextResponse {
  return new NextResponse(new Uint8Array(audio.bytes), {
    headers: {
      "Content-Type": audio.mime,
      "Content-Length": String(audio.bytes.length),
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
