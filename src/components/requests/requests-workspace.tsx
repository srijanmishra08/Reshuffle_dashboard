"use client";

import Link from "next/link";
import { Mic, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import {
  kindLabels,
  nextStatuses,
  priorityLabels,
  requestKindValues,
  requestPriorityValues,
  requestStatusValues,
  statusLabels,
  type RequestKind,
  type RequestPriority,
  type RequestStatus,
} from "@/lib/schemas/client-requests";
import { useStaff } from "@/lib/use-staff";

type Details = { whereInApp?: string | null; whatHappens?: string | null; expected?: string | null; steps?: string[]; clarifyingQuestion?: string | null; confidence?: number | null };
type Row = {
  id: string;
  number: string;
  companyId: string;
  companyName: string;
  projectId: string | null;
  projectName: string | null;
  submittedByName: string;
  submittedByEmail: string | null;
  channel: string;
  clientText: string;
  hasAudio: boolean;
  audioSeconds: number | null;
  transcript: string | null;
  language: string | null;
  kind: RequestKind;
  priority: RequestPriority;
  title: string;
  summary: string;
  details: Details;
  clientAck: string | null;
  aiStatus: string;
  aiModel: string | null;
  aiError: string | null;
  editedByTeam: boolean;
  status: RequestStatus;
  statusLabel: string;
  assigneeUserId: string | null;
  assigneeName: string | null;
  assigneeFreelancerId: string | null;
  freelancerName: string | null;
  taskId: string | null;
  resolutionNote: string | null;
  createdAt: string;
};
type Update = { id: string; authorRole: string; authorName: string; kind: string; body: string; fromStatus: string | null; toStatus: string | null; internal: boolean; createdAt: string };
type Detail = Row & { updates: Update[]; projects: { id: string; name: string; status: string }[]; task: { id: string; title: string; status: string; projectId: string } | null };
type Freelancer = { id: string; freelancer: string };

const input = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900";
const label = "block text-xs text-slate-500";
const button = "rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50";

const priorityTone: Record<string, string> = { URGENT: "bg-red-100 text-red-800", HIGH: "bg-amber-100 text-amber-800", NORMAL: "bg-slate-100 text-slate-700", LOW: "bg-slate-50 text-slate-500" };
const kindTone: Record<string, string> = { BUG: "bg-red-50 text-red-700", CHANGE: "bg-sky-50 text-sky-700", FEATURE: "bg-violet-50 text-violet-700", MAINTENANCE: "bg-emerald-50 text-emerald-700", QUESTION: "bg-amber-50 text-amber-700", OTHER: "bg-slate-100 text-slate-600" };
const statusTone: Record<string, string> = { NEW: "bg-amber-100 text-amber-800", ACKNOWLEDGED: "bg-slate-100 text-slate-700", IN_PROGRESS: "bg-sky-100 text-sky-800", RESOLVED: "bg-emerald-100 text-emerald-800", CLOSED: "bg-emerald-50 text-emerald-700", WONT_DO: "bg-slate-100 text-slate-500" };
const languageNames: Record<string, string> = { en: "English", hi: "Hindi", hinglish: "Hinglish", other: "Other" };

const chip = (tone: string, text: string) => <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{text}</span>;
const when = (d: string) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const clock = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");

/** The team's queue of client requests: what came in, what the AI made of it, who is on it, and the thread with the client. */
export function RequestsWorkspace({ openId }: { openId?: string }) {
  const [status, setStatus] = useState("OPEN");
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [selected, setSelected] = useState<string | undefined>(openId);
  const [error, setError] = useState("");
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const params = new URLSearchParams({ status });
    if (kind) params.set("kind", kind);
    if (q.trim()) params.set("q", q.trim());
    try {
      const data = await api<Row[]>(`/api/client-requests?${params}`);
      if (mine === seq.current) {
        setRows(data);
        setError("");
      }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : "Could not load requests");
    }
  }, [status, kind, q]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(poll);
    };
  }, [load]);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-2">
          <label className={label}>
            Status
            <select value={status} onChange={(e) => setStatus(e.target.value)} className={input}>
              <option value="OPEN">Open</option>
              <option value="ALL">All</option>
              {requestStatusValues.map((s) => (
                <option key={s} value={s}>{statusLabels[s]}</option>
              ))}
            </select>
          </label>
          <label className={label}>
            Kind
            <select value={kind} onChange={(e) => setKind(e.target.value)} className={input}>
              <option value="">Any</option>
              {requestKindValues.map((k) => (
                <option key={k} value={k}>{kindLabels[k]}</option>
              ))}
            </select>
          </label>
          <label className={`${label} min-w-40 flex-1`}>
            Search
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="REQ-12, client, words…" className={input} />
          </label>
          <button type="button" onClick={() => void load()} className={`${button} mb-0.5`} aria-label="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
        {error ? <p className="mt-3 text-sm text-red-600" role="alert">{error}</p> : null}
        {rows === null ? (
          <p className="mt-4 text-sm text-slate-500">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No requests here. Clients send them from their portal with text or a voice note.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setSelected(r.id)}
                  className={`block w-full rounded-lg px-2 py-2.5 text-left hover:bg-slate-50 ${selected === r.id ? "bg-slate-100" : ""}`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-500">{r.number}</span>
                    {chip(statusTone[r.status] ?? "", r.statusLabel)}
                    {chip(kindTone[r.kind] ?? "", kindLabels[r.kind] ?? r.kind)}
                    {r.priority !== "NORMAL" ? chip(priorityTone[r.priority] ?? "", priorityLabels[r.priority] ?? r.priority) : null}
                    {r.hasAudio ? <Mic className="h-3.5 w-3.5 text-slate-400" aria-label="Voice note" /> : null}
                  </div>
                  <p className="mt-1 text-sm font-medium text-slate-900">{r.title || "Reading…"}</p>
                  <p className="text-xs text-slate-500">
                    {r.companyName} · {when(r.createdAt)}
                    {r.assigneeName || r.freelancerName ? ` · ${[r.assigneeName, r.freelancerName].filter(Boolean).join(", ")}` : ""}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="min-w-0">
        {selected ? (
          <RequestDetail key={selected} id={selected} onChanged={() => void load()} />
        ) : (
          <div className="rounded-xl border border-dashed border-slate-300 p-6 text-sm text-slate-500">Pick a request to see what the client said and work on it.</div>
        )}
      </section>
    </div>
  );
}

function RequestDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const { staff } = useStaff();
  const [freelancers, setFreelancers] = useState<Freelancer[]>([]);

  const load = useCallback(async () => {
    try {
      setDetail(await api<Detail>(`/api/client-requests/${id}`));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the request");
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
      api<Freelancer[]>("/api/freelancers")
        .then((list) => setFreelancers(list.filter((f) => f.freelancer)))
        .catch(() => undefined);
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function run(name: string, url: string, method: string, body?: unknown) {
    setBusy(name);
    setError("");
    try {
      setDetail(await api<Detail>(url, { method, ...(body === undefined ? {} : jsonBody(body)) }));
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work");
      return false;
    } finally {
      setBusy("");
    }
  }

  if (!detail) return <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">{error || "Loading…"}</div>;
  const d = detail;
  const details = d.details ?? {};

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-slate-500">{d.number}</span>
          {chip(statusTone[d.status] ?? "", d.statusLabel)}
          {chip(kindTone[d.kind] ?? "", kindLabels[d.kind] ?? d.kind)}
          {chip(priorityTone[d.priority] ?? "", priorityLabels[d.priority] ?? d.priority)}
        </div>
        <h2 className="mt-2 text-lg font-semibold text-slate-900">{d.title}</h2>
        <p className="text-sm text-slate-500">
          <Link href={`/crm/${d.companyId}`} className="text-sky-700 hover:underline">{d.companyName}</Link>
          {d.projectName && d.projectId ? (
            <>
              {" · "}
              <Link href={`/projects/${d.projectId}`} className="text-sky-700 hover:underline">{d.projectName}</Link>
            </>
          ) : null}
          {` · from ${d.submittedByName}${d.submittedByEmail ? ` (${d.submittedByEmail})` : ""} · ${when(d.createdAt)}`}
        </p>
        {error ? <p className="mt-2 text-sm text-red-600" role="alert">{error}</p> : null}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-900">What the client said</h3>
        {d.clientText ? <p className="mt-2 whitespace-pre-wrap text-sm text-slate-800">{d.clientText}</p> : null}
        {d.hasAudio ? (
          <div className="mt-2 space-y-1">
            <audio controls preload="none" src={`/api/client-requests/${d.id}/audio`} className="w-full max-w-md" aria-label="Client's voice note" />
            <p className="text-xs text-slate-500">Voice note {clock(d.audioSeconds)}</p>
            {d.transcript ? <p className="rounded-lg bg-slate-50 p-2 text-sm italic text-slate-700">Transcript: {d.transcript}</p> : <p className="text-xs text-slate-500">Not transcribed. Listen to it.</p>}
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">What the AI understood</h3>
          <button type="button" disabled={Boolean(busy)} onClick={() => void run("ai", `/api/client-requests/${d.id}/analyse`, "POST")} className={button}>
            {busy === "ai" ? "Reading…" : "Run AI again"}
          </button>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {d.aiStatus === "DONE" ? `Read by ${d.aiModel}` : d.aiStatus === "FALLBACK" ? "Read by keywords only, please check it" : d.aiStatus === "PENDING" ? "Still reading…" : "Could not be read"}
          {d.language ? ` · ${languageNames[d.language] ?? d.language}` : ""}
          {typeof details.confidence === "number" ? ` · ${Math.round(details.confidence * 100)}% sure` : ""}
          {d.editedByTeam ? " · corrected by the team" : ""}
        </p>
        {d.aiError ? <p className="mt-1 text-xs text-amber-700">{d.aiError}</p> : null}
        {d.summary ? <p className="mt-2 whitespace-pre-wrap text-sm text-slate-800">{d.summary}</p> : null}
        <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-[8rem_1fr]">
          {details.whereInApp ? (<><dt className="text-slate-500">Where</dt><dd>{details.whereInApp}</dd></>) : null}
          {details.whatHappens ? (<><dt className="text-slate-500">What happens</dt><dd>{details.whatHappens}</dd></>) : null}
          {details.expected ? (<><dt className="text-slate-500">Expected</dt><dd>{details.expected}</dd></>) : null}
        </dl>
        {details.steps && details.steps.length > 0 ? (
          <ol className="mt-2 list-decimal pl-5 text-sm text-slate-700">
            {details.steps.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
        ) : null}
        {details.clarifyingQuestion ? <p className="mt-2 text-sm text-amber-800">Ask the client: {details.clarifyingQuestion}</p> : null}
        {d.clientAck ? <p className="mt-2 text-xs text-slate-500">Shown to the client: “{d.clientAck}”</p> : null}
        <EditReading detail={d} busy={Boolean(busy)} onSave={(patch) => run("edit", `/api/client-requests/${d.id}`, "PATCH", patch)} />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-900">Who is on it</h3>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label className={label}>
            Team member
            <select
              value={d.assigneeUserId ?? ""}
              disabled={Boolean(busy)}
              onChange={(e) => void run("assign", `/api/client-requests/${d.id}`, "PATCH", { assigneeUserId: e.target.value || null })}
              className={input}
            >
              <option value="">Nobody</option>
              {staff.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <label className={label}>
            Freelancer
            <select
              value={d.assigneeFreelancerId ?? ""}
              disabled={Boolean(busy)}
              onChange={(e) => void run("assign", `/api/client-requests/${d.id}`, "PATCH", { assigneeFreelancerId: e.target.value || null })}
              className={input}
            >
              <option value="">Nobody</option>
              {freelancers.map((f) => <option key={f.id} value={f.id}>{f.freelancer}</option>)}
            </select>
          </label>
        </div>
        {d.task ? (
          <p className="mt-3 text-sm text-slate-700">
            On the task board: <Link href={`/projects/${d.task.projectId}`} className="text-sky-700 hover:underline">{d.task.title}</Link>{" "}
            <span className="text-xs text-slate-500">({d.task.status.replace("_", " ").toLowerCase()})</span>
          </p>
        ) : (
          <MakeTask detail={d} busy={Boolean(busy)} onMake={(body) => run("task", `/api/client-requests/${d.id}/task`, "POST", body)} />
        )}
      </div>

      <StatusPanel detail={d} busy={Boolean(busy)} onChange={(body) => run("status", `/api/client-requests/${d.id}/status`, "POST", body)} />

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-900">Thread</h3>
        <ol className="mt-2 space-y-2">
          {d.updates.map((u) => (
            <li key={u.id} className={`rounded-lg p-2.5 text-sm ${u.internal ? "bg-amber-50" : u.authorRole === "CLIENT" ? "bg-sky-50" : "bg-slate-50"}`}>
              <p className="text-xs text-slate-500">
                {u.authorRole === "SYSTEM" ? "System" : u.authorRole === "CLIENT" ? `${u.authorName} (client)` : u.authorName} · {when(u.createdAt)}
                {u.toStatus ? ` · ${statusLabels[u.fromStatus as RequestStatus] ?? u.fromStatus ?? ""} → ${statusLabels[u.toStatus as RequestStatus] ?? u.toStatus}` : ""}
                {u.internal ? " · team only" : ""}
              </p>
              {u.body ? <p className="mt-0.5 whitespace-pre-wrap text-slate-800">{u.body}</p> : null}
            </li>
          ))}
        </ol>
        <NoteForm busy={Boolean(busy)} onSend={(body) => run("note", `/api/client-requests/${d.id}/comment`, "POST", body)} />
      </div>
    </div>
  );
}

function EditReading({ detail, busy, onSave }: { detail: Detail; busy: boolean; onSave: (patch: Record<string, unknown>) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<RequestKind>(detail.kind);
  const [priority, setPriority] = useState<RequestPriority>(detail.priority);
  const [title, setTitle] = useState(detail.title);
  const [summary, setSummary] = useState(detail.summary);
  const [projectId, setProjectId] = useState(detail.projectId ?? "");

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`${button} mt-3`}>
        Correct it
      </button>
    );
  }
  return (
    <form
      className="mt-3 space-y-2 rounded-lg border border-slate-200 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onSave({ kind, priority, title, summary, projectId: projectId || null })) setOpen(false);
      }}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <label className={label}>
          Kind
          <select value={kind} onChange={(e) => setKind(e.target.value as RequestKind)} className={input}>
            {requestKindValues.map((k) => <option key={k} value={k}>{kindLabels[k]}</option>)}
          </select>
        </label>
        <label className={label}>
          Priority
          <select value={priority} onChange={(e) => setPriority(e.target.value as RequestPriority)} className={input}>
            {requestPriorityValues.map((p) => <option key={p} value={p}>{priorityLabels[p]}</option>)}
          </select>
        </label>
        <label className={label}>
          Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={input}>
            <option value="">None</option>
            {detail.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <label className={label}>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className={input} />
      </label>
      <label className={label}>
        Summary for the developer
        <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} maxLength={4000} className={input} />
      </label>
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !title.trim()} className={primary}>Save</button>
        <button type="button" onClick={() => setOpen(false)} className={button}>Cancel</button>
      </div>
    </form>
  );
}

function MakeTask({ detail, busy, onMake }: { detail: Detail; busy: boolean; onMake: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [projectId, setProjectId] = useState(detail.projectId ?? detail.projects[0]?.id ?? "");
  const [dueDate, setDueDate] = useState("");
  if (detail.projects.length === 0) {
    return <p className="mt-3 text-xs text-slate-500">This client has no project yet, so there is no task board to put it on. Assign it above and resolve it here.</p>;
  }
  return (
    <div className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-3">
      <label className={label}>
        Put it on the task board of
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={input}>
          {detail.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className={label}>
        Due
        <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={input} />
      </label>
      <button type="button" disabled={busy || !projectId} onClick={() => void onMake({ projectId, dueDate: dueDate || null })} className={primary}>
        Make a task
      </button>
      <p className="w-full text-xs text-slate-500">The freelancer chosen above gets it on their task list; the request moves to In progress and the client sees that.</p>
    </div>
  );
}

function StatusPanel({ detail, busy, onChange }: { detail: Detail; busy: boolean; onChange: (body: { status: RequestStatus; note?: string }) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  const options = nextStatuses(detail.status);
  const needsNote = (s: RequestStatus) => s === "RESOLVED" || s === "WONT_DO";
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h3 className="text-sm font-semibold text-slate-900">Move it along</h3>
      {detail.resolutionNote && (detail.status === "RESOLVED" || detail.status === "WONT_DO" || detail.status === "CLOSED") ? (
        <p className="mt-2 rounded-lg bg-emerald-50 p-2 text-sm text-emerald-900">Told the client: {detail.resolutionNote}</p>
      ) : null}
      <label className={`${label} mt-2`}>
        Note to the client <span className="text-slate-400">(needed to resolve or decline; the client sees it and gets an email)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={4000} placeholder="What was done, in words the client understands" className={input} />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((s) => (
          <button
            key={s}
            type="button"
            disabled={busy || (needsNote(s) && !note.trim())}
            onClick={async () => {
              if (await onChange({ status: s, ...(note.trim() ? { note: note.trim() } : {}) })) setNote("");
            }}
            className={s === "RESOLVED" ? "rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50" : button}
          >
            {s === "RESOLVED" ? "Resolve" : s === "WONT_DO" ? "Won't do" : s === "ACKNOWLEDGED" && (detail.status === "CLOSED" || detail.status === "RESOLVED") ? "Reopen" : statusLabels[s]}
          </button>
        ))}
      </div>
    </div>
  );
}

function NoteForm({ busy, onSend }: { busy: boolean; onSend: (body: { body: string; internal: boolean }) => Promise<boolean> }) {
  const [body, setBody] = useState("");
  const [toClient, setToClient] = useState(false);
  return (
    <div className="mt-3 space-y-2">
      <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={4000} placeholder={toClient ? "Message to the client" : "Note for the team"} className={input} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={toClient} onChange={(e) => setToClient(e.target.checked)} /> Send to the client (they get an email)
        </label>
        <button
          type="button"
          disabled={busy || !body.trim()}
          onClick={async () => {
            if (await onSend({ body: body.trim(), internal: !toClient })) setBody("");
          }}
          className={primary}
        >
          {toClient ? "Send to client" : "Add note"}
        </button>
      </div>
    </div>
  );
}
