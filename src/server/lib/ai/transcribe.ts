/**
 * Speech to text for client voice notes. Any OpenAI-compatible `/audio/transcriptions` endpoint works:
 * OpenAI (default, `gpt-4o-transcribe`) or Groq (`TRANSCRIBE_BASE_URL=https://api.groq.com/openai/v1`,
 * `TRANSCRIBE_MODEL=whisper-large-v3`). Plain `fetch`, no SDK, like the Gmail client.
 */
export interface Transcriber {
  readonly name: string;
  transcribe(input: { bytes: Buffer; mime: string; filename: string }): Promise<{ text: string }>;
}

export class TranscribeError extends Error {}

const PROMPT =
  "A client's voice note about their business software (app, website, dashboard). The speaker may use Hindi, English or Hinglish (Hindi and English mixed). Keep English words in English.";

export function openAiCompatibleTranscriber(options: { apiKey: string; baseUrl?: string; model?: string; fetchImpl?: typeof fetch }): Transcriber {
  const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = options.model ?? "gpt-4o-transcribe";
  const doFetch = options.fetchImpl ?? fetch;
  return {
    name: model,
    async transcribe({ bytes, mime, filename }) {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), filename);
      form.append("model", model);
      form.append("prompt", PROMPT);
      form.append("response_format", "json");
      const res = await doFetch(`${baseUrl}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${options.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new TranscribeError(`Transcription failed (${res.status})`);
      const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      return { text };
    },
  };
}

/** The configured transcriber, or null when `TRANSCRIBE_API_KEY` is not set (voice notes are then kept but not transcribed). */
export function getTranscriber(): Transcriber | null {
  const apiKey = process.env.TRANSCRIBE_API_KEY;
  if (!apiKey) return null;
  return openAiCompatibleTranscriber({
    apiKey,
    baseUrl: process.env.TRANSCRIBE_BASE_URL || undefined,
    model: process.env.TRANSCRIBE_MODEL || undefined,
  });
}
