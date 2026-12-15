"use client";

import { Mic, Send, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import { pollWhileVisible } from "@/lib/poll";
import { MAX_VOICE_SECONDS, requestStatusLabels, requestTypeLabels, type RequestStatus, type RequestType } from "@/lib/schemas/client-requests";

/** One request as the client's API returns it (see `clientView` in services/client-requests.ts). */
type Update = { id: string; authorRole: string; authorName: string | null; kind: string; toStatus: string | null; body: string | null; createdAt: string };
type ClientRequest = {
  id: string;
  channel: string;
  clientText: string | null;
  transcript: string | null;
  hasAudio: boolean;
  audioSeconds: number | null;
  title: string;
  type: string;
  status: string;
  projectName: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updates: Update[];
};

/** The browser's speech recognition (Chrome and Edge). Not in TypeScript's DOM types, so only what is used here. */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
};
function makeRecognition(lang: string): Recognition | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) return null;
  const r = new Ctor();
  r.lang = lang;
  r.continuous = true;
  r.interimResults = false;
  return r;
}

function pickMime(): string {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  if (typeof MediaRecorder === "undefined") return "";
  return options.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

const when = (value: string) =>
  new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const statusTone: Record<string, string> = {
  NEW: "bg-stone-100 text-stone-700",
  ACKNOWLEDGED: "bg-sky-100 text-sky-800",
  IN_PROGRESS: "bg-amber-100 text-amber-800",
  RESOLVED: "bg-emerald-100 text-emerald-800",
  CLOSED: "bg-emerald-100 text-emerald-800",
  DECLINED: "bg-rose-100 text-rose-800",
};

/**
 * The client's way to talk to the team: one text bar and a microphone. Below it, every request they have sent with
 * its status and the team's updates. Hindi, English and Hinglish are all fine; the team's AI reads them.
 */
export function ClientRequests({ projects, readOnly = false }: { projects: { id: string; name: string }[]; readOnly?: boolean }) {
  const [requests, setRequests] = useState<ClientRequest[] | null>(null);
  const [loadError, setLoadError] = useState("");

  const load = async () => {
    try {
      setRequests(await api<ClientRequest[]>("/api/portal/client/requests"));
      setLoadError("");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load your requests");
    }
  };

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const stop = pollWhileVisible(() => void load(), 30_000);
    return () => {
      window.clearTimeout(first);
      stop();
    };
  }, []);

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-stone-900">Tell us what you need</h2>
        <p className="text-xs text-stone-500">A problem, a change or something new. Type or speak, in Hindi, English or Hinglish.</p>
      </div>
      {readOnly ? (
        <p className="mt-3 text-sm text-stone-500">This is a read-only preview, so nothing can be sent.</p>
      ) : (
        <Composer projects={projects} onSent={() => void load()} />
      )}
      <div className="mt-5">
        <h3 className="text-sm font-semibold text-stone-900">Your requests</h3>
        {loadError ? <p className="mt-2 text-sm text-rose-600" role="alert">{loadError}</p> : null}
        {requests === null && !loadError ? <p className="mt-2 text-sm text-stone-500">Loading...</p> : null}
        {requests && requests.length === 0 ? <p className="mt-2 text-sm text-stone-500">Nothing sent yet. Whatever you send shows here with every update from the team.</p> : null}
        <ul className="mt-2 space-y-3">
          {(requests ?? []).map((r) => (
            <RequestItem key={r.id} request={r} readOnly={readOnly} onChange={() => void load()} />
          ))}
        </ul>
      </div>
    </section>
  );
}

function Composer({ projects, onSent }: { projects: { id: string; name: string }[]; onSent: () => void }) {
  const [text, setText] = useState("");
  const [projectId, setProjectId] = useState(projects.length === 1 ? projects[0].id : "");
  const [lang, setLang] = useState("hi-IN");
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; url: string; seconds: number; transcript: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");

  const recorder = useRef<MediaRecorder | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const heard = useRef<string[]>([]);
  const timer = useRef<number | null>(null);
  const started = useRef(0);

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    },
    []
  );

  function stopRecording() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    try {
      recognition.current?.stop();
    } catch {
      // already stopped
    }
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    setRecording(false);
  }

  async function startRecording() {
    setError("");
    setSent("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record audio. Please type your message instead.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone access was blocked. Allow it in the browser and try again, or type your message.");
      return;
    }
    const mime = pickMime();
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      const length = Math.max(1, Math.round((Date.now() - started.current) / 1000));
      setClip({ blob, url: URL.createObjectURL(blob), seconds: length, transcript: heard.current.join(" ").trim() });
    };
    heard.current = [];
    const speech = makeRecognition(lang);
    if (speech) {
      speech.onresult = (event) => {
        heard.current = Array.from(event.results)
          .filter((r) => r.isFinal)
          .map((r) => r[0]?.transcript ?? "");
      };
      speech.onerror = () => undefined;
      try {
        speech.start();
      } catch {
        // Speech recognition is a bonus; recording carries on without it.
      }
    }
    recognition.current = speech;
    recorder.current = rec;
    started.current = Date.now();
    rec.start(1000);
    setSeconds(0);
    setRecording(true);
    timer.current = window.setInterval(() => {
      const elapsed = Math.round((Date.now() - started.current) / 1000);
      setSeconds(elapsed);
      if (elapsed >= MAX_VOICE_SECONDS) stopRecording();
    }, 500);
  }

  function discardClip() {
    if (clip) URL.revokeObjectURL(clip.url);
    setClip(null);
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (busy || recording) return;
    if (!text.trim() && !clip) {
      setError("Type a message or record a voice note.");
      return;
    }
    setBusy(true);
    setError("");
    setSent("");
    try {
      if (clip) {
        const form = new FormData();
        if (text.trim()) form.append("text", text.trim());
        if (projectId) form.append("projectId", projectId);
        form.append("audioSeconds", String(clip.seconds));
        if (clip.transcript) form.append("browserTranscript", clip.transcript);
        const ext = clip.blob.type.includes("mp4") ? "m4a" : clip.blob.type.includes("ogg") ? "ogg" : "webm";
        form.append("audio", clip.blob, `voice-note.${ext}`);
        const res = await fetch("/api/portal/client/requests", { method: "POST", body: form });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(json.error ?? "Could not send the voice note");
      } else {
        await api("/api/portal/client/requests", { method: "POST", ...jsonBody({ text: text.trim(), projectId: projectId || undefined }) });
      }
      setText("");
      discardClip();
      setSent("Sent. The team has it and you will see every update below.");
      onSent();
      // Triage runs in the background; look again shortly for the team's acknowledgement.
      window.setTimeout(onSent, 15_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={send} className="mt-3 space-y-2">
      <div className="flex items-end gap-2">
        <textarea
          rows={2}
          value={text}
          maxLength={5000}
          onChange={(e) => setText(e.target.value)}
          aria-label="Your message"
          placeholder="Example: Billing page pe invoice download nahi ho raha"
          className="min-h-[2.75rem] min-w-0 flex-1 resize-y rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
        />
        {recording ? (
          <button type="button" onClick={stopRecording} aria-label="Stop recording" className="flex h-11 items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-sm font-medium text-white">
            <Square className="h-4 w-4" aria-hidden /> {clock(seconds)}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void startRecording()}
            disabled={busy || clip !== null}
            aria-label="Record a voice note"
            title="Record a voice note"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-stone-300 bg-white text-stone-800 hover:bg-stone-50 disabled:opacity-40"
          >
            <Mic className="h-5 w-5" aria-hidden />
          </button>
        )}
        <button type="submit" disabled={busy || recording} aria-label="Send" className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-stone-900 px-4 text-sm font-medium text-white disabled:opacity-50">
          <Send className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">{busy ? "Sending" : "Send"}</span>
        </button>
      </div>

      {recording ? (
        <p className="flex items-center gap-2 text-xs text-rose-700" role="status">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-rose-600" /> Recording. Speak normally and press stop when you are done (up to 3 minutes).
        </p>
      ) : null}

      {clip ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-stone-50 px-3 py-2">
          <audio controls src={clip.url} className="h-9 max-w-full" />
          <span className="text-xs text-stone-500">{clock(clip.seconds)}</span>
          <button type="button" onClick={discardClip} className="flex items-center gap-1 text-xs text-stone-600 hover:text-rose-700">
            <Trash2 className="h-3.5 w-3.5" aria-hidden /> Discard
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600">
        {projects.length > 1 ? (
          <label className="flex items-center gap-1.5">
            About
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900">
              <option value="">Not sure / general</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex items-center gap-1.5">
          I will speak in
          <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={recording} className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900">
            <option value="hi-IN">Hindi / Hinglish</option>
            <option value="en-IN">English</option>
          </select>
        </label>
      </div>

      {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
      {sent ? <p className="text-sm text-emerald-700" role="status">{sent}</p> : null}
    </form>
  );
}

function RequestItem({ request, readOnly, onChange }: { request: ClientRequest; readOnly: boolean; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const closed = ["RESOLVED", "CLOSED", "DECLINED"].includes(request.status);

  async function send(reopen: boolean) {
    if (!reply.trim()) {
      setError(reopen ? "Tell the team what is still wrong." : "Write a reply.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(`/api/portal/client/requests/${request.id}/reply`, { method: "POST", ...jsonBody({ body: reply.trim(), reopen }) });
      setReply("");
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send the reply");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl border border-stone-200 p-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full flex-wrap items-center justify-between gap-2 text-left">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-stone-900">{request.title}</span>
          <span className="block text-xs text-stone-500">
            {request.channel === "VOICE" ? "Voice note" : "Message"} · {when(request.createdAt)}
            {request.projectName ? ` · ${request.projectName}` : ""}
            {request.type !== "OTHER" ? ` · ${requestTypeLabels[request.type as RequestType] ?? request.type}` : ""}
          </span>
        </span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusTone[request.status] ?? statusTone.NEW}`}>
          {requestStatusLabels[request.status as RequestStatus] ?? request.status}
        </span>
      </button>

      {closed && request.resolutionNote ? <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{request.resolutionNote}</p> : null}

      {open ? (
        <div className="mt-3 space-y-2">
          {request.clientText ? <p className="whitespace-pre-wrap text-sm text-stone-800">{request.clientText}</p> : null}
          {request.hasAudio ? <audio controls preload="none" src={`/api/portal/client/requests/${request.id}/audio`} className="h-9 max-w-full" /> : null}
          {request.transcript ? <p className="text-xs italic text-stone-500">&ldquo;{request.transcript}&rdquo;</p> : null}

          <ul className="space-y-2">
            {request.updates.map((u) => (
              <li key={u.id} className={`rounded-lg px-3 py-2 text-sm ${u.authorRole === "CLIENT" ? "bg-stone-50" : "bg-sky-50"}`}>
                <p className="flex flex-wrap items-center gap-2 text-xs text-stone-500">
                  <span className="font-medium text-stone-700">{u.authorRole === "CLIENT" ? (u.authorName ?? "You") : "Reshuffle"}</span>
                  <span>{when(u.createdAt)}</span>
                  {u.toStatus ? <span className="rounded-full bg-white px-2 py-0.5 font-medium text-stone-700">{requestStatusLabels[u.toStatus as RequestStatus] ?? u.toStatus}</span> : null}
                </p>
                {u.body ? <p className="mt-0.5 whitespace-pre-wrap text-stone-900">{u.body}</p> : null}
              </li>
            ))}
          </ul>

          {readOnly ? null : (
            <div className="space-y-1.5">
              <textarea
                rows={2}
                value={reply}
                maxLength={2000}
                onChange={(e) => setReply(e.target.value)}
                aria-label="Reply to the team"
                placeholder={closed ? "Is it working? Tell us if anything is still wrong." : "Add more detail for the team"}
                className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
              />
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void send(false)} className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                  Reply
                </button>
                {closed ? (
                  <button type="button" disabled={busy} onClick={() => void send(true)} className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 disabled:opacity-50">
                    Still not fixed
                  </button>
                ) : null}
              </div>
              {error ? <p className="text-xs text-rose-600" role="alert">{error}</p> : null}
            </div>
          )}
        </div>
      ) : null}
    </li>
  );
}
