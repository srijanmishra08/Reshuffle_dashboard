"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Send, Square, Trash2 } from "lucide-react";
import { api, jsonBody } from "@/lib/api";
import { pollWhileVisible } from "@/lib/poll";
import { MAX_RECORDING_SECONDS, requestKindLabels, requestStatusLabels, type RequestKind, type RequestStatus } from "@/lib/schemas/requests";
import { Card, Pill, day } from "@/components/portal/ui";

type Event = { id: string; type: string; authorRole: string; authorName: string; body: string; toStatus: string | null; createdAt: string };
type ClientRequest = {
  id: string;
  channel: string;
  body: string;
  transcript: string | null;
  hasAudio: boolean;
  kind: RequestKind;
  title: string;
  status: RequestStatus;
  reply: string | null;
  resolutionNote: string | null;
  createdAt: string;
  hasUpdate: boolean;
  events: Event[];
};

/* Browser speech recognition (Chrome, Edge, Safari). Not in the DOM typings, so described here. */
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

const statusTone = (s: RequestStatus) => (s === "RESOLVED" || s === "CLOSED" ? "good" : s === "WONT_DO" ? "warn" : s === "IN_PROGRESS" ? "info" : "wait");
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/**
 * What a client sees to talk to the team: a text bar and a voice bar. A voice note is recorded in the browser, and where
 * the browser can, its words are written down while the client speaks so they can check them before sending.
 */
export function RequestBox({ projects, readOnly = false }: { projects: { id: string; name: string }[]; readOnly?: boolean }) {
  const [items, setItems] = useState<ClientRequest[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [text, setText] = useState("");
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sentNote, setSentNote] = useState("");

  // Voice
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [lang, setLang] = useState("hi-IN");
  const [transcript, setTranscript] = useState("");
  const [interim, setInterim] = useState("");
  const [audio, setAudio] = useState<{ blob: Blob; url: string; seconds: number } | null>(null);
  const [canListen, setCanListen] = useState(false);
  const [canRecord, setCanRecord] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | null>(null);
  const started = useRef(0);

  const load = useCallback(async () => {
    try {
      const rows = await api<ClientRequest[]>("/api/portal/client/requests");
      setItems(rows);
      setLoadError("");
      if (!readOnly && rows.some((r) => r.hasUpdate)) {
        // Shown once with the badge; the next load clears it.
        void api("/api/portal/client/requests/seen", { method: "POST" }).catch(() => undefined);
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load your requests");
    }
  }, [readOnly]);

  useEffect(() => {
    const first = setTimeout(() => {
      setCanListen(recognitionCtor() !== null);
      setCanRecord(typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined");
      void load();
    }, 0);
    const stop = pollWhileVisible(() => void load(), 30_000);
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [load]);

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
      recognition.current?.stop();
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    },
    []
  );

  function stopRecording() {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    recognition.current?.stop();
    recorder.current?.stop();
    setRecording(false);
    setInterim("");
  }

  function discardVoice() {
    if (audio) URL.revokeObjectURL(audio.url);
    setAudio(null);
    setTranscript("");
    setInterim("");
  }

  async function startRecording() {
    setError("");
    setSentNote("");
    discardVoice();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Allow microphone access in your browser to record a voice note.");
      return;
    }
    const mimeType = pickMime();
    const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    chunks.current = [];
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.current.push(e.data);
    };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks.current, { type: rec.mimeType || mimeType || "audio/webm" });
      const length = Math.round((Date.now() - started.current) / 1000);
      if (blob.size > 0) setAudio({ blob, url: URL.createObjectURL(blob), seconds: length });
    };
    recorder.current = rec;
    started.current = Date.now();
    rec.start(1000);

    const Ctor = recognitionCtor();
    if (Ctor) {
      const r = new Ctor();
      r.lang = lang;
      r.continuous = true;
      r.interimResults = true;
      r.onresult = (e) => {
        let finalText = "";
        let partial = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) finalText += res[0].transcript;
          else partial += res[0].transcript;
        }
        if (finalText) setTranscript((t) => `${t} ${finalText}`.trim());
        setInterim(partial);
      };
      r.onerror = () => undefined;
      r.onend = () => {
        // Chrome ends recognition after a pause; carry on while still recording.
        if (recorder.current?.state === "recording") {
          try {
            r.start();
          } catch {
            /* already started */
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

    setSeconds(0);
    setRecording(true);
    timer.current = window.setInterval(() => {
      const s = Math.round((Date.now() - started.current) / 1000);
      setSeconds(s);
      if (s >= MAX_RECORDING_SECONDS) stopRecording();
    }, 500);
  }

  async function send() {
    setError("");
    setSentNote("");
    if (!text.trim() && !transcript.trim() && !audio) {
      setError("Type a message or record a voice note.");
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set("body", text.trim());
      form.set("transcript", transcript.trim());
      if (projectId) form.set("projectId", projectId);
      if (audio) {
        const ext = audio.blob.type.includes("mp4") ? "m4a" : audio.blob.type.includes("ogg") ? "ogg" : "webm";
        form.set("audio", audio.blob, `voice-note.${ext}`);
        form.set("audioSeconds", String(audio.seconds));
      }
      const res = await fetch("/api/portal/client/requests", { method: "POST", body: form });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not send your request");
      setText("");
      discardVoice();
      setSentNote("Sent. The team has it, and you will see updates here.");
      await load();
      // The AI reading arrives a few seconds later.
      window.setTimeout(() => void load(), 8000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your request");
    } finally {
      setBusy(false);
    }
  }

  const disabled = readOnly || busy;

  return (
    <div id="requests" className="space-y-5">
      <Card title="Tell us what you need" note="Report a problem, ask for a change or a new feature. Hindi, English or Hinglish.">
        {readOnly ? <p className="mb-2 text-xs text-stone-500">Preview: sending is off.</p> : null}
        <div className="space-y-3">
          <label className="block">
            <span className="sr-only">Type your message</span>
            <textarea
              rows={3}
              value={text}
              maxLength={4000}
              disabled={disabled}
              onChange={(e) => setText(e.target.value)}
              placeholder="Type here… e.g. “Billing page pe invoice download nahi ho raha”"
              className="block w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 disabled:bg-stone-50"
            />
          </label>

          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              {recording ? (
                <button type="button" onClick={stopRecording} className="inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-sm font-medium text-white">
                  <Square className="h-4 w-4" aria-hidden /> Stop · {clock(seconds)}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startRecording()}
                  disabled={disabled || !canRecord}
                  className="inline-flex items-center gap-1.5 rounded-full bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  <Mic className="h-4 w-4" aria-hidden /> {audio ? "Record again" : "Record a voice note"}
                </button>
              )}
              {canListen ? (
                <label className="text-xs text-stone-600">
                  I will speak in{" "}
                  <select value={lang} disabled={recording} onChange={(e) => setLang(e.target.value)} className="rounded-md border border-stone-300 bg-white px-1.5 py-1 text-xs">
                    <option value="hi-IN">Hindi / Hinglish</option>
                    <option value="en-IN">English</option>
                  </select>
                </label>
              ) : null}
              {recording ? <span className="h-2 w-2 animate-pulse rounded-full bg-rose-600" aria-label="Recording" /> : null}
            </div>
            {!canRecord ? <p className="mt-2 text-xs text-stone-500">This browser cannot record audio. Please type your message.</p> : null}
            {audio && !recording ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <audio controls src={audio.url} className="h-9 max-w-full" />
                <span className="text-xs text-stone-500">{clock(audio.seconds)}</span>
                <button type="button" onClick={discardVoice} className="inline-flex items-center gap-1 text-xs text-stone-600 hover:text-rose-700">
                  <Trash2 className="h-3.5 w-3.5" aria-hidden /> Discard
                </button>
              </div>
            ) : null}
            {recording || transcript || interim || audio ? (
              <label className="mt-3 block text-xs text-stone-600">
                {canListen ? "What we heard (correct it if needed)" : "Add a few words about the voice note (optional)"}
                <textarea
                  rows={2}
                  value={recording && interim ? `${transcript} ${interim}`.trim() : transcript}
                  readOnly={recording}
                  maxLength={4000}
                  onChange={(e) => setTranscript(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
                />
              </label>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {projects.length > 1 ? (
              <label className="text-xs text-stone-600">
                About{" "}
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={disabled} className="rounded-md border border-stone-300 bg-white px-2 py-1 text-xs">
                  <option value="">Any project</option>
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
              onClick={() => void send()}
              disabled={disabled || recording}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden /> {busy ? "Sending…" : "Send"}
            </button>
            {error ? <span className="text-xs text-rose-600" role="alert">{error}</span> : null}
            {sentNote ? <span className="text-xs text-emerald-700" role="status">{sentNote}</span> : null}
          </div>
        </div>
      </Card>

      <Card title="Your requests" note="Updates from the team appear here">
        {loadError ? <p className="text-sm text-rose-600">{loadError}</p> : null}
        {items === null ? (
          <p className="text-sm text-stone-500">Loading…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-stone-500">Nothing sent yet.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {items.map((r) => (
              <RequestItem key={r.id} item={r} readOnly={readOnly} onChanged={load} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function RequestItem({ item, readOnly, onChanged }: { item: ClientRequest; readOnly: boolean; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const finished = item.status === "RESOLVED" || item.status === "WONT_DO";

  async function act(action: "CONFIRM" | "REOPEN" | "COMMENT") {
    if ((action === "REOPEN" || action === "COMMENT") && !reply.trim()) {
      setError(action === "REOPEN" ? "Tell the team what still needs work." : "Write your comment.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(`/api/portal/client/requests/${item.id}/reply`, { method: "POST", ...jsonBody({ action, body: reply.trim() }) });
      setReply("");
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  const words = item.body || item.transcript || (item.hasAudio ? "Voice note" : "");
  return (
    <li className="py-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full flex-wrap items-center justify-between gap-2 text-left">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-stone-900">
            {item.title || words.slice(0, 80)}
            {item.hasUpdate ? <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">New update</span> : null}
          </span>
          <span className="text-xs text-stone-500">
            {requestKindLabels[item.kind] ?? item.kind} · {item.channel === "VOICE" ? "Voice note" : "Message"} · {day(item.createdAt)}
          </span>
        </span>
        <Pill tone={statusTone(item.status)}>{requestStatusLabels[item.status] ?? item.status}</Pill>
      </button>

      {item.resolutionNote && finished ? (
        <p className={`mt-2 rounded-lg px-3 py-2 text-sm ${item.status === "RESOLVED" ? "bg-emerald-50 text-emerald-900" : "bg-stone-100 text-stone-800"}`}>{item.resolutionNote}</p>
      ) : null}
      {!finished && item.status !== "CLOSED" && item.reply ? <p className="mt-2 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">{item.reply}</p> : null}

      {open ? (
        <div className="mt-3 space-y-3 border-l-2 border-stone-200 pl-3">
          {words ? <p className="whitespace-pre-wrap text-sm text-stone-700">“{words}”</p> : null}
          <ol className="space-y-1.5">
            {item.events.map((e) => (
              <li key={e.id} className="text-xs text-stone-600">
                <span className="font-medium text-stone-800">{e.authorRole === "CLIENT" ? "You" : e.authorName || "Reshuffle team"}</span> · {day(e.createdAt)}
                {e.type === "CREATED" ? " · sent the request" : e.toStatus ? ` · ${requestStatusLabels[e.toStatus as RequestStatus] ?? e.toStatus}` : ""}
                {e.body && e.type !== "CREATED" ? <span className="block whitespace-pre-wrap text-sm text-stone-700">{e.body}</span> : null}
              </li>
            ))}
          </ol>
          {readOnly ? null : (
            <div className="space-y-2">
              <textarea
                rows={2}
                value={reply}
                maxLength={2000}
                onChange={(e) => setReply(e.target.value)}
                placeholder={finished || item.status === "CLOSED" ? "Anything still not right? Tell us here." : "Add more details for the team"}
                className="block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm"
              />
              <div className="flex flex-wrap items-center gap-2">
                {finished ? (
                  <>
                    <button disabled={busy} onClick={() => void act("CONFIRM")} className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                      All good, close it
                    </button>
                    <button disabled={busy} onClick={() => void act("REOPEN")} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium disabled:opacity-50">
                      Still needs work
                    </button>
                  </>
                ) : item.status === "CLOSED" ? (
                  <button disabled={busy} onClick={() => void act("REOPEN")} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium disabled:opacity-50">
                    Reopen
                  </button>
                ) : (
                  <button disabled={busy} onClick={() => void act("COMMENT")} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium disabled:opacity-50">
                    Add comment
                  </button>
                )}
                {error ? <span className="text-xs text-rose-600" role="alert">{error}</span> : null}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </li>
  );
}
