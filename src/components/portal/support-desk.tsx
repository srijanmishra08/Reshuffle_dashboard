"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import { MAX_AUDIO_SECONDS, ticketKindLabels, ticketStatusLabels } from "@/lib/schemas/support";

type Update = { id: string; authorRole: string; authorName: string; body: string; statusTo: string | null; createdAt: string | Date };
export type PortalTicket = {
  id: string;
  number: number;
  channel: string;
  message: string;
  hasAudio: boolean;
  kind: string;
  title: string;
  summary: string;
  status: string;
  projectName: string | null;
  resolution: string | null;
  resolvedAt: string | Date | null;
  createdAt: string | Date;
  updates: Update[];
};
type Project = { id: string; name: string };

/* The browser's speech recogniser is not in the DOM types yet; only the parts used here. */
type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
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

const when = (d: string | Date) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(d));
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const statusTone: Record<string, string> = {
  NEW: "bg-sky-100 text-sky-800",
  IN_PROGRESS: "bg-amber-100 text-amber-800",
  WAITING_CLIENT: "bg-rose-100 text-rose-800",
  RESOLVED: "bg-emerald-100 text-emerald-800",
  CLOSED: "bg-stone-200 text-stone-700",
};

async function submitForm(form: FormData) {
  const res = await fetch("/api/portal/client/tickets", { method: "POST", body: form, cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as { data?: PortalTicket; error?: string };
  if (!res.ok || !json.data) throw new Error(json.error ?? "Could not send your request");
  return json.data;
}

/**
 * The client's whole support area: a text bar and a voice bar to tell the team what they need, in English,
 * Hindi or Hinglish, and below them every request with what the team understood and what they did.
 */
export function SupportDesk({ tickets, projects, readOnly = false }: { tickets: PortalTicket[]; projects: Project[]; readOnly?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [projectId, setProjectId] = useState(projects.length === 1 ? projects[0].id : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<PortalTicket | null>(null);

  // Voice bar state.
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audio, setAudio] = useState<{ blob: Blob; url: string; seconds: number } | null>(null);
  const [transcript, setTranscript] = useState("");
  const [interim, setInterim] = useState("");
  const [speechLang, setSpeechLang] = useState("hi-IN");
  const [voiceSupported, setVoiceSupported] = useState(true);
  const [speechSupported, setSpeechSupported] = useState(true);
  const recorder = useRef<MediaRecorder | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | null>(null);
  const started = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setVoiceSupported(typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined");
      setSpeechSupported(recognitionCtor() !== null);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
      recognition.current?.stop();
      if (recorder.current?.state === "recording") recorder.current.stop();
    },
    []
  );

  function stopRecording() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setRecording(false);
    const r = recognition.current;
    recognition.current = null;
    r?.stop();
    if (recorder.current?.state === "recording") recorder.current.stop();
    setInterim("");
  }

  async function startRecording() {
    setError("");
    setSent(null);
    if (audio) URL.revokeObjectURL(audio.url);
    setAudio(null);
    setTranscript("");
    setInterim("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Allow the microphone in your browser to record a voice note.");
      return;
    }
    const mime = pickMime();
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    chunks.current = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      const blob = new Blob(chunks.current, { type: rec.mimeType || mime || "audio/webm" });
      const length = Math.round((Date.now() - started.current) / 1000);
      setAudio({ blob, url: URL.createObjectURL(blob), seconds: length });
    };
    recorder.current = rec;
    started.current = Date.now();
    rec.start(1000);
    setSeconds(0);
    setRecording(true);
    timer.current = window.setInterval(() => {
      const elapsed = Math.round((Date.now() - started.current) / 1000);
      setSeconds(elapsed);
      if (elapsed >= MAX_AUDIO_SECONDS) stopRecording();
    }, 500);

    // Live transcript, where the browser offers it (Chrome, Edge, Safari). It is only a draft the client can fix.
    const Ctor = recognitionCtor();
    if (Ctor) {
      const r = new Ctor();
      r.lang = speechLang;
      r.continuous = true;
      r.interimResults = true;
      r.onresult = (e) => {
        let finalText = "";
        let interimText = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const result = e.results[i];
          if (result.isFinal) finalText += result[0].transcript;
          else interimText += result[0].transcript;
        }
        if (finalText) setTranscript((prev) => `${prev} ${finalText}`.trim());
        setInterim(interimText);
      };
      r.onerror = () => undefined;
      r.onend = () => {
        // Chrome stops listening after a pause; keep going while still recording.
        if (recognition.current === r && recorder.current?.state === "recording") {
          try {
            r.start();
          } catch {
            /* already running */
          }
        }
      };
      try {
        r.start();
        recognition.current = r;
      } catch {
        recognition.current = null;
      }
    }
  }

  function discardVoice() {
    if (audio) URL.revokeObjectURL(audio.url);
    setAudio(null);
    setTranscript("");
  }

  async function send(kind: "text" | "voice") {
    setError("");
    const form = new FormData();
    if (kind === "text") {
      if (!text.trim()) {
        setError("Write what you need first.");
        return;
      }
      form.set("message", text.trim());
    } else {
      if (!audio) return;
      form.set("message", transcript.trim());
      form.set("audioSeconds", String(Math.min(audio.seconds, MAX_AUDIO_SECONDS)));
      const ext = audio.blob.type.includes("mp4") ? "m4a" : audio.blob.type.includes("ogg") ? "ogg" : "webm";
      form.set("audio", audio.blob, `voice-note.${ext}`);
    }
    if (projectId) form.set("projectId", projectId);
    setBusy(true);
    try {
      const ticket = await submitForm(form);
      setSent(ticket);
      if (kind === "text") setText("");
      else discardVoice();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your request");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-stone-900">Tell us what you need</h2>
        <p className="mt-0.5 text-sm text-stone-600">
          A problem, a change, a new feature or upkeep. Type it or speak it, in English, Hindi or Hinglish. We read it and get back to you here.
        </p>

        {projects.length > 1 ? (
          <label className="mt-3 block text-xs text-stone-600">
            Which project? <span className="text-stone-400">(optional)</span>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-2 py-2 text-sm text-stone-900 sm:w-72">
              <option value="">Not sure / general</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        ) : null}

        {/* Text bar */}
        <div className="mt-4">
          <label htmlFor="support-text" className="text-xs font-medium uppercase tracking-wide text-stone-500">Text</label>
          <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-end">
            <textarea
              id="support-text"
              rows={3}
              value={text}
              maxLength={5000}
              disabled={readOnly || busy}
              onChange={(e) => setText(e.target.value)}
              placeholder="Example: Billing page pe payment button kaam nahi kar raha, kal se customers complain kar rahe hain."
              className="block w-full flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 disabled:bg-stone-50"
            />
            <button
              type="button"
              disabled={readOnly || busy || !text.trim()}
              onClick={() => void send("text")}
              className="rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40"
            >
              {busy && !audio ? "Sending..." : "Send"}
            </button>
          </div>
        </div>

        {/* Voice bar */}
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-stone-500">Voice</span>
            {speechSupported ? (
              <label className="text-xs text-stone-500">
                I will speak in{" "}
                <select value={speechLang} disabled={recording} onChange={(e) => setSpeechLang(e.target.value)} className="rounded border border-stone-300 bg-white px-1 py-0.5 text-xs">
                  <option value="hi-IN">Hindi / Hinglish</option>
                  <option value="en-IN">English</option>
                </select>
              </label>
            ) : null}
          </div>
          {!voiceSupported ? (
            <p className="mt-1 rounded-xl border border-dashed border-stone-300 px-3 py-3 text-sm text-stone-500">This browser cannot record audio. Type your request above instead.</p>
          ) : (
            <div className="mt-1 rounded-xl border border-stone-300 bg-stone-50 px-3 py-3">
              {!audio ? (
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={readOnly || busy}
                    onClick={() => (recording ? stopRecording() : void startRecording())}
                    aria-pressed={recording}
                    className={`flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40 ${recording ? "bg-rose-600" : "bg-stone-900"}`}
                  >
                    <span aria-hidden className={`inline-block h-2.5 w-2.5 rounded-full ${recording ? "animate-pulse bg-white" : "bg-rose-500"}`} />
                    {recording ? `Stop  ${clock(seconds)}` : "Record a voice note"}
                  </button>
                  <span className="text-xs text-stone-500">{recording ? "Speak now. Up to 5 minutes." : "Tap, speak, then tap again to stop."}</span>
                </div>
              ) : (
                <div className="space-y-2">
                  <audio controls src={audio.url} className="w-full" />
                  <label className="block text-xs text-stone-600">
                    What we heard {speechSupported ? <span className="text-stone-400">(fix anything we got wrong)</span> : <span className="text-stone-400">(optional: type what you said)</span>}
                    <textarea
                      rows={3}
                      value={transcript}
                      maxLength={5000}
                      onChange={(e) => setTranscript(e.target.value)}
                      className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
                    />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={readOnly || busy} onClick={() => void send("voice")} className="rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40">
                      {busy ? "Sending..." : "Send voice note"}
                    </button>
                    <button type="button" disabled={busy} onClick={discardVoice} className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm text-stone-700">
                      Record again
                    </button>
                  </div>
                </div>
              )}
              {recording && (transcript || interim) ? (
                <p className="mt-2 text-sm text-stone-700">
                  {transcript} <span className="text-stone-400">{interim}</span>
                </p>
              ) : null}
            </div>
          )}
        </div>

        {readOnly ? <p className="mt-3 text-xs text-stone-500">Preview: sending is off.</p> : null}
        {error ? <p className="mt-3 text-sm text-rose-600" role="alert">{error}</p> : null}
        {sent ? (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900" role="status">
            Received as request #{sent.number}: <span className="font-medium">{sent.title}</span>. The team has been told, and you will see their updates below.
          </div>
        ) : null}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-stone-900">Your requests</h2>
        {tickets.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-stone-300 bg-white px-4 py-6 text-center text-sm text-stone-500">Nothing yet. Anything you send appears here with its progress.</p>
        ) : (
          tickets.map((t) => <TicketCard key={t.id} ticket={t} readOnly={readOnly} />)
        )}
      </section>
    </div>
  );
}

function TicketCard({ ticket: t, readOnly }: { ticket: PortalTicket; readOnly: boolean }) {
  const router = useRouter();
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  const thread = t.updates.filter((u) => u.body.trim() && u.authorRole !== "SYSTEM");

  async function sendReply() {
    if (!reply.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/portal/client/tickets/${t.id}/reply`, { method: "POST", ...jsonBody({ body: reply.trim() }) });
      setReply("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your reply");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs text-stone-500">
            #{t.number} · {ticketKindLabels[t.kind as keyof typeof ticketKindLabels] ?? t.kind} · {when(t.createdAt)}
            {t.projectName ? ` · ${t.projectName}` : ""}
            {t.channel === "VOICE" ? " · voice note" : ""}
          </p>
          <h3 className="mt-0.5 text-sm font-semibold text-stone-900">{t.title}</h3>
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusTone[t.status] ?? "bg-stone-100 text-stone-700"}`}>
          {ticketStatusLabels[t.status as keyof typeof ticketStatusLabels] ?? t.status}
        </span>
      </div>

      {t.summary ? (
        <p className="mt-2 text-sm text-stone-700">
          <span className="text-stone-500">What we understood: </span>
          {t.summary}
        </p>
      ) : null}

      {t.message || t.hasAudio ? (
        <div className="mt-2">
          <button type="button" onClick={() => setShowOriginal((v) => !v)} className="text-xs text-sky-700 hover:underline">
            {showOriginal ? "Hide what you sent" : "Show what you sent"}
          </button>
          {showOriginal ? (
            <div className="mt-1 space-y-2 rounded-lg bg-stone-50 px-3 py-2">
              {t.hasAudio ? <audio controls preload="none" src={`/api/portal/client/tickets/${t.id}/audio`} className="w-full" /> : null}
              {t.message ? <p className="whitespace-pre-wrap text-sm text-stone-700">{t.message}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {t.status === "RESOLVED" && t.resolution ? (
        <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
          <p className="text-xs font-medium text-emerald-800">Resolved{t.resolvedAt ? ` on ${when(t.resolvedAt)}` : ""}</p>
          <p className="mt-0.5 whitespace-pre-wrap text-sm text-emerald-950">{t.resolution}</p>
        </div>
      ) : null}

      {thread.length > 0 ? (
        <ul className="mt-3 space-y-2 border-l-2 border-stone-100 pl-3">
          {thread.map((u) => (
            <li key={u.id} className="text-sm">
              <p className="text-xs text-stone-500">
                {u.authorRole === "CLIENT" ? "You" : `${u.authorName || "Reshuffle team"} (team)`} · {when(u.createdAt)}
              </p>
              <p className="whitespace-pre-wrap text-stone-800">{u.body}</p>
            </li>
          ))}
        </ul>
      ) : null}

      {t.status !== "CLOSED" && !readOnly ? (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <textarea
            rows={1}
            value={reply}
            maxLength={5000}
            onChange={(e) => setReply(e.target.value)}
            placeholder={t.status === "RESOLVED" ? "Still not right? Tell us and we will reopen it." : "Add more detail or reply to the team"}
            className="block w-full flex-1 rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
          />
          <button type="button" disabled={busy || !reply.trim()} onClick={() => void sendReply()} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 disabled:opacity-40">
            {t.status === "RESOLVED" ? "Reopen" : "Reply"}
          </button>
        </div>
      ) : null}
      {error ? <p className="mt-1 text-xs text-rose-600" role="alert">{error}</p> : null}
    </article>
  );
}
