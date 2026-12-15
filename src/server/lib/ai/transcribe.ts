/**
 * Speech to text for client voice notes. Any OpenAI-compatible `/audio/transcriptions` endpoint works
 * (`TRANSCRIBE_API_URL`, `TRANSCRIBE_API_KEY`, `TRANSCRIBE_MODEL`). Hindi and Hinglish speech is common, so the
 * language is left to the service to detect. `getTranscriber()` returns null when nothing is configured.
 */
export type Transcriber = {
  transcribe(audio: Buffer, mime: string, fileName: string): Promise<string>;
};

export function httpTranscriber(url: string, apiKey: string, model: string): Transcriber {
  return {
    async transcribe(audio, mime, fileName) {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), fileName);
      form.append("model", model);
      form.append("response_format", "json");
      // Hints the vocabulary: Hindi and English mixed, about software.
      form.append("prompt", "Client voice note about their software, in Hindi, English or Hinglish.");
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`Speech-to-text failed (${res.status})`);
      const json = (await res.json().catch(() => null)) as { text?: unknown } | null;
      if (!json || typeof json.text !== "string") throw new Error("Speech-to-text returned no text");
      return json.text.trim();
    },
  };
}

export function getTranscriber(): Transcriber | null {
  const url = process.env.TRANSCRIBE_API_URL;
  const key = process.env.TRANSCRIBE_API_KEY;
  if (!url || !key) return null;
  return httpTranscriber(url, key, process.env.TRANSCRIBE_MODEL || "whisper-1");
}
