"use client";

import { Mic, Send, Square, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MAX_RECORDING_SECONDS, MAX_REQUEST_TEXT } from "@/lib/schemas/client-requests";

/** The browser's speech recogniser (Chrome, Edge, Android). Not in every TypeScript DOM library, so typed here. */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

type Project = { id: string; name: string };

/**
 * What the client sees first: one text bar and one voice button. Type or speak in Hindi, English or Hinglish.
 * A voice note is recorded in the browser; where the browser can, it also writes a live transcript (hi-IN handles
 * Hindi, English and mixed speech) that the client can correct before sending.
 */
export function RequestComposer({ projects, readOnly = false }: { projects: Project[]; readOnly?: boolean }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [projectId, setProjectId] = useState("");
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audio, setAudio] = useState<{ blob: Blob; url: string; seconds: number } | null>(null);
  const [transcript, setTranscript] = useState("");
  const [interim, setInterim] = useState("");
  const [canTranscribe, setCanTranscribe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");

  const recorder = useRef<MediaRecorder | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const started = useRef(0);

  // Release the microphone when the page closes.
  useEffect(() => {
    return () => {
      if (timer.current) clearInterval(timer.current);
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
      recognition.current?.stop();
    };
  }, []);
  // Free the preview of a discarded or sent voice note.
  useEffect(() => {
    const url = audio?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [audio]);

  function stopRecording() {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    recognition.current?.stop();
    recognition.current = null;
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    recorder.current = null;
    setRecording(false);
  }

  async function startRecording() {
    setError("");
    setSent("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record voice notes. Please type your message instead.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Allow microphone access to record a voice note, or type your message instead.");
      return;
    }
    const mime = pickMime();
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 32000 }) : new MediaRecorder(stream);
    chunks.current = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks.current, { type: rec.mimeType || mime || "audio/webm" });
      const length = Math.round((Date.now() - started.current) / 1000);
      setAudio({ blob, url: URL.createObjectURL(blob), seconds: length });
    };
    recorder.current = rec;
    started.current = Date.now();
    rec.start(1000);
    setRecording(true);
    setSeconds(0);
    setAudio(null);
    setTranscript("");
    setInterim("");
    timer.current = setInterval(() => {
      const s = Math.round((Date.now() - started.current) / 1000);
      setSeconds(s);
      if (s >= MAX_RECORDING_SECONDS) stopRecording();
    }, 500);

    const Ctor = recognitionCtor();
    setCanTranscribe(Ctor !== null);
    if (Ctor) {
      const r = new Ctor();
      r.lang = "hi-IN";
      r.continuous = true;
      r.interimResults = true;
      r.onresult = (e) => {
        let finalText = "";
        let pending = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const result = e.results[i];
          if (result.isFinal) finalText += `${result[0].transcript} `;
          else pending += result[0].transcript;
        }
        if (finalText) setTranscript((t) => `${t}${finalText}`.slice(0, MAX_REQUEST_TEXT));
        setInterim(pending);
      };
      r.onerror = () => undefined;
      r.onend = () => setInterim("");
      try {
        r.start();
        recognition.current = r;
      } catch {
        recognition.current = null;
      }
    }
  }

  function discardAudio() {
    setAudio(null);
    setTranscript("");
    setInterim("");
  }

  async function send() {
    if (busy) return;
    const text = message.trim();
    if (!text && !audio) {
      setError("Type a message or record a voice note.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      let response: Response;
      if (audio) {
        const form = new FormData();
        const ext = audio.blob.type.includes("mp4") ? "m4a" : audio.blob.type.includes("ogg") ? "ogg" : "webm";
        form.set("audio", audio.blob, `voice-note.${ext}`);
        form.set("message", text);
        form.set("transcript", transcript.trim());
        form.set("audioSeconds", String(audio.seconds));
        if (projectId) form.set("projectId", projectId);
        response = await fetch("/api/portal/client/requests", { method: "POST", body: form });
      } else {
        response = await fetch("/api/portal/client/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text, projectId: projectId || null }),
        });
      }
      const json = (await response.json().catch(() => ({}))) as { data?: { ref: string }; error?: string };
      if (!response.ok) throw new Error(json.error ?? "Could not send. Please try again.");
      setMessage("");
      discardAudio();
      setSent(`Sent as ${json.data?.ref ?? "a new request"}. We will update you here.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (readOnly) {
    return <p className="rounded-2xl border border-stone-200 bg-white p-5 text-sm text-stone-500">Preview of a real account: sending requests is off.</p>;
  }

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5" aria-label="Send a request">
      <label htmlFor="request-text" className="block text-base font-semibold text-stone-900">
        What do you need?
      </label>
      <p className="mt-0.5 text-xs text-stone-500">
        Type or speak in Hindi, English or Hinglish: a problem, a change, something new, or upkeep. हिंदी में भी लिख या बोल सकते हैं।
      </p>

      <div className="mt-3 flex items-end gap-2">
        <textarea
          id="request-text"
          rows={2}
          value={message}
          maxLength={MAX_REQUEST_TEXT}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
          placeholder="For example: Invoice page pe save karne par error aa raha hai"
          className="min-h-[3rem] flex-1 resize-y rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={busy || recording || (!message.trim() && !audio)}
          aria-label="Send"
          className="inline-flex h-12 items-center gap-1.5 rounded-xl bg-stone-900 px-4 text-sm font-medium text-white disabled:opacity-40"
        >
          <Send className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{busy ? "Sending…" : "Send"}</span>
        </button>
      </div>

      <div className="mt-3 rounded-xl border border-dashed border-stone-300 bg-stone-50 p-3">
        {recording ? (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={stopRecording} className="inline-flex items-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-sm font-medium text-white">
              <Square className="h-4 w-4" aria-hidden /> Stop
            </button>
            <span className="flex items-center gap-2 text-sm text-rose-700" aria-live="polite">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-600" aria-hidden /> Recording {clock(seconds)} / {clock(MAX_RECORDING_SECONDS)}
            </span>
          </div>
        ) : audio ? (
          <div className="flex flex-wrap items-center gap-3">
            <audio controls src={audio.url} className="h-10 max-w-full" />
            <span className="text-xs text-stone-500">{clock(audio.seconds)}</span>
            <button type="button" onClick={discardAudio} className="inline-flex items-center gap-1 text-xs text-stone-600 hover:text-rose-700">
              <Trash2 className="h-3.5 w-3.5" aria-hidden /> Discard
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void startRecording()}
            className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-stone-800 shadow-sm ring-1 ring-stone-300 hover:ring-stone-500"
          >
            <Mic className="h-4 w-4" aria-hidden /> Record a voice note
          </button>
        )}

        {recording || audio ? (
          <label className="mt-3 block text-xs text-stone-600">
            {canTranscribe ? "What we heard (you can correct it)" : "Your browser cannot write down speech. Add a few words about the voice note if you like (optional)."}
            <textarea
              rows={2}
              value={recording && interim ? `${transcript}${interim}` : transcript}
              readOnly={recording}
              maxLength={MAX_REQUEST_TEXT}
              onChange={(e) => setTranscript(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
            />
          </label>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {projects.length > 0 ? (
          <label className="text-xs text-stone-600">
            About
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="ml-2 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900">
              <option value="">Not sure / general</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span />
        )}
        {audio && !recording ? (
          <button type="button" onClick={() => void send()} disabled={busy} className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
            {busy ? "Sending…" : "Send voice note"}
          </button>
        ) : null}
      </div>

      {error ? (
        <p className="mt-2 text-sm text-rose-600" role="alert">
          {error}
        </p>
      ) : null}
      {sent ? (
        <p className="mt-2 text-sm text-emerald-700" role="status">
          {sent}
        </p>
      ) : null}
    </section>
  );
}
