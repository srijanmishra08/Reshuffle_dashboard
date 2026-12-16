"use client";

import { Mic, Send, Square, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MAX_AUDIO_SECONDS, MAX_REQUEST_TEXT } from "@/lib/schemas/client-requests";

type Project = { id: string; name: string };
type Recording = { blob: Blob; url: string; seconds: number; mime: string };

/** Browsers record different formats: Chrome and Android webm/opus, Safari and iOS mp4. Pick the first one this browser can make. */
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
const extensionFor = (mime: string) => (mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm");
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/**
 * What a client uses to tell the team anything: a text bar and a voice bar. Hindi, English or Hinglish all work; the team's AI reads
 * it into a bug, change, feature, maintenance or question. Text and a voice note can go together.
 */
export function RequestComposer({ projects, readOnly = false }: { projects: Project[]; readOnly?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [projectId, setProjectId] = useState(projects.length === 1 ? projects[0].id : "");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedRef = useRef(0);
  const urlRef = useRef<string | null>(null);

  // Let go of the microphone and the preview when the page closes.
  useEffect(
    () => () => {
      if (timerRef.current) clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  function discardRecording() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setRecording(null);
  }

  function stopRecording() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
  }

  async function startRecording() {
    setError("");
    setSent("");
    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record audio. Please type your message instead.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone access was blocked. Allow the microphone for this site, or type your message.");
      return;
    }
    discardRecording();
    const mimeType = RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setIsRecording(false);
      const mime = recorder.mimeType || mimeType || "audio/webm";
      const blob = new Blob(chunksRef.current, { type: mime });
      if (blob.size === 0) {
        setError("Nothing was recorded. Try again.");
        return;
      }
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      setRecording({ blob, url, seconds: Math.max(1, Math.round((Date.now() - startedRef.current) / 1000)), mime });
    };
    startedRef.current = Date.now();
    setElapsed(0);
    recorder.start(1000);
    setIsRecording(true);
    timerRef.current = setInterval(() => {
      const seconds = Math.round((Date.now() - startedRef.current) / 1000);
      setElapsed(seconds);
      if (seconds >= MAX_AUDIO_SECONDS) stopRecording();
    }, 500);
  }

  async function send() {
    if (!text.trim() && !recording) {
      setError("Type a message or record a voice note first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("text", text.trim());
      if (projectId) form.append("projectId", projectId);
      if (recording) {
        form.append("audio", recording.blob, `voice-note.${extensionFor(recording.mime)}`);
        form.append("audioSeconds", String(recording.seconds));
      }
      const res = await fetch("/api/portal/client/requests", { method: "POST", body: form, cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as { data?: { number: string }; error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not send your message");
      setText("");
      discardRecording();
      setSent(`Sent as ${json.data?.number ?? "a new request"}. The team has it and you will see every update here.`);
      router.refresh();
      // The AI's reply to the client arrives a few seconds later.
      setTimeout(() => router.refresh(), 8000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your message");
    } finally {
      setBusy(false);
    }
  }

  if (readOnly) return <p className="text-sm text-stone-500">Preview: sending messages is off.</p>;

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="sr-only">Your message</span>
        <textarea
          rows={3}
          value={text}
          maxLength={MAX_REQUEST_TEXT}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type here: something not working, a change you want, a new feature… Hindi, English or Hinglish is fine."
          className="block w-full resize-y rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-500 focus:outline-none"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
        {isRecording ? (
          <>
            <span className="inline-flex items-center gap-2 text-sm font-medium text-rose-700" role="status">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-600" aria-hidden /> Recording {clock(elapsed)}
            </span>
            <button type="button" onClick={stopRecording} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white">
              <Square className="h-3.5 w-3.5" aria-hidden /> Stop
            </button>
          </>
        ) : recording ? (
          <>
            <audio controls src={recording.url} className="h-9 max-w-full flex-1" aria-label="Your voice note" />
            <span className="text-xs text-stone-500">{clock(recording.seconds)}</span>
            <button type="button" onClick={discardRecording} className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-700">
              <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => void startRecording()} className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 hover:bg-stone-100">
              <Mic className="h-4 w-4 text-rose-600" aria-hidden /> Record a voice note
            </button>
            <span className="text-xs text-stone-500">Up to 5 minutes. Speak in any language.</span>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {projects.length > 1 ? (
          <label className="text-xs text-stone-600">
            About{" "}
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="ml-1 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900">
              <option value="">Any / not sure</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          disabled={busy || isRecording}
          onClick={() => void send()}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          <Send className="h-4 w-4" aria-hidden /> {busy ? "Sending…" : "Send"}
        </button>
      </div>
      {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
      {sent ? <p className="text-sm text-emerald-700" role="status">{sent}</p> : null}
    </div>
  );
}
