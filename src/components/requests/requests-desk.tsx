"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Mic, RefreshCw } from "lucide-react";
import { api, jsonBody } from "@/lib/api";
import { pollWhileVisible } from "@/lib/poll";
import {
  requestKindLabels,
  requestKinds,
  requestPriorities,
  requestPriorityLabels,
  requestStatusLabels,
  type RequestKind,
  type RequestPriority,
  type RequestStatus,
} from "@/lib/schemas/requests";
import { useStaff } from "@/lib/use-staff";

type Row = {
  id: string;
  companyId: string;
  companyName: string;
  projectName: string | null;
  submittedByName: string;
  channel: string;
  kind: RequestKind;
  title: string;
  priority: RequestPriority;
  language: string | null;
  status: RequestStatus;
  aiStatus: string;
  assigneeName: string | null;
  taskId: string | null;
  createdAt: string;
};
type Listing = { rows: Row[]; counts: Partial<Record<RequestStatus, number>> };
type Event = { id: string; type: string; authorRole: string; authorName: string; body: string; public: boolean; toStatus: string | null; createdAt: string };
type Detail = {
  id: string;
  companyId: string;
  companyName: string;
  projectId: string | null;
  projectName: string | null;
  projects: { id: string; name: string }[];
  submittedByName: string;
  channel: string;
  body: string;
  transcript: string | null;
  hasAudio: boolean;
  audioSeconds: number | null;
  kind: RequestKind;
  title: string;
  summary: string;
  priority: RequestPriority;
  language: string | null;
  aiDetails: { steps?: string[]; acceptance?: string[]; area?: string } | null;
  aiReply: string | null;
  aiStatus: string;
  aiModel: string | null;
  aiError: string | null;
  status: RequestStatus;
  assigneeUserId: string | null;
  assigneeName: string | null;
  taskId: string | null;
  resolutionNote: string | null;
  createdAt: string;
  events: Event[];
};
type Resolved = Detail & { email?: { sent: boolean; to?: string; error?: string } };

const FILTERS: { key: string; label: string }[] = [
  { key: "OPEN", label: "Open" },
  { key: "NEW", label: "New" },
  { key: "IN_PROGRESS", label: "In progress" },
  { key: "RESOLVED", label: "Resolved" },
  { key: "CLOSED", label: "Closed" },
  { key: "ALL", label: "All" },
];
const priorityTone: Record<RequestPriority, string> = {
  URGENT: "bg-rose-100 text-rose-800",
  HIGH: "bg-amber-100 text-amber-800",
  MEDIUM: "bg-sky-100 text-sky-800",
  LOW: "bg-slate-100 text-slate-700",
};
const languageLabel: Record<string, string> = { en: "English", hi: "Hindi", hinglish: "Hinglish" };
const when = (d: string) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const button = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50";
const field = "rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900";

/** The team's inbox of client requests: filter, open one, assign it, put it on a task board, resolve it. */
export function RequestsDesk({ initialOpen }: { initialOpen?: string }) {
  const [filter, setFilter] = useState("OPEN");
  const [kind, setKind] = useState("");
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(initialOpen ?? null);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ status: filter });
    if (kind) params.set("kind", kind);
    if (mine) params.set("mine", "1");
    if (q.trim()) params.set("q", q.trim());
    try {
      setListing(await api<Listing>(`/api/client-requests?${params}`));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load requests");
    }
  }, [filter, kind, mine, q]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const stop = pollWhileVisible(() => void load(), 45_000);
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [load]);

  function open(id: string | null) {
    setOpenId(id);
    window.history.replaceState(null, "", id ? `/requests?open=${id}` : "/requests");
  }

  const counts = listing?.counts ?? {};
  const openCount = (counts.NEW ?? 0) + (counts.TRIAGED ?? 0) + (counts.IN_PROGRESS ?? 0);

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section className="space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => {
            const n = f.key === "OPEN" ? openCount : f.key === "ALL" ? undefined : counts[f.key as RequestStatus];
            return (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`rounded-full px-3 py-1 text-xs font-medium ${filter === f.key ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
              >
                {f.label}
                {n ? ` · ${n}` : ""}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search words or client" className={`${field} min-w-0 flex-1`} aria-label="Search requests" />
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={field} aria-label="Type">
            <option value="">Any type</option>
            {requestKinds.map((k) => (
              <option key={k} value={k}>
                {requestKindLabels[k]}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-xs text-slate-600">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Mine
          </label>
        </div>
        {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
        {!listing ? (
          <p className="text-sm text-slate-500">Loading requests…</p>
        ) : listing.rows.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">No requests here. Clients send them from their portal.</p>
        ) : (
          <ul className="space-y-2">
            {listing.rows.map((r) => (
              <li key={r.id}>
                <button
                  onClick={() => open(r.id)}
                  className={`w-full rounded-xl border p-3 text-left text-sm ${openId === r.id ? "border-slate-900 bg-slate-50" : "border-slate-200 bg-white hover:border-slate-300"}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-slate-900">{r.title || "Client request"}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${priorityTone[r.priority] ?? ""}`}>{requestPriorityLabels[r.priority] ?? r.priority}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {r.companyName}
                    {r.projectName ? ` · ${r.projectName}` : ""} · {requestKindLabels[r.kind] ?? r.kind}
                    {r.channel === "VOICE" ? " · voice" : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {requestStatusLabels[r.status]} · {when(r.createdAt)}
                    {r.assigneeName ? ` · ${r.assigneeName}` : " · unassigned"}
                    {r.aiStatus === "PENDING" ? " · AI reading…" : r.aiStatus !== "DONE" ? " · AI not run" : ""}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        {openId ? (
          <RequestPanel key={openId} id={openId} onChanged={load} onClose={() => open(null)} />
        ) : (
          <p className="rounded-xl border border-dashed border-slate-300 p-6 text-sm text-slate-500">Pick a request to read it, assign it and reply to the client.</p>
        )}
      </section>
    </div>
  );
}

function RequestPanel({ id, onChanged, onClose }: { id: string; onChanged: () => Promise<void>; onClose: () => void }) {
  const { staff } = useStaff();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [notePublic, setNotePublic] = useState(false);
  const [resolution, setResolution] = useState("");
  const [outcome, setOutcome] = useState<"RESOLVED" | "WONT_DO">("RESOLVED");
  const [notify, setNotify] = useState(true);
  const [boardProject, setBoardProject] = useState("");
  const [boardDue, setBoardDue] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await api<Detail>(`/api/client-requests/${id}`);
      setDetail(d);
      setBoardProject((p) => p || d.projectId || d.projects[0]?.id || "");
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the request");
    }
  }, [id]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const stop = pollWhileVisible(() => void load(), 30_000);
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [load]);

  async function run(label: string, call: () => Promise<Resolved>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const d = await call();
      setDetail(d);
      if (d.email) {
        setNotice(d.email.sent ? `${label}. Email sent to ${d.email.to}.` : `${label}. The client sees it in their portal${d.email.error ? `; email not sent: ${d.email.error}` : ""}.`);
      } else setNotice(label);
      await onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>, label = "Saved") => run(label, () => api<Resolved>(`/api/client-requests/${id}`, { method: "PATCH", ...jsonBody(body) }));

  if (!detail) return <p className="text-sm text-slate-500">{error || "Loading…"}</p>;
  const d = detail;
  const isOpen = d.status === "NEW" || d.status === "TRIAGED" || d.status === "IN_PROGRESS";

  return (
    <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-slate-900">{d.title || "Client request"}</h2>
          <p className="text-xs text-slate-600">
            <Link href={`/crm/${d.companyId}`} className="hover:underline">
              {d.companyName}
            </Link>
            {d.submittedByName ? ` · from ${d.submittedByName}` : ""} · {when(d.createdAt)} · {requestStatusLabels[d.status]}
          </p>
        </div>
        <button onClick={onClose} className={button}>
          Close
        </button>
      </div>
      {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
      {notice ? <p className="text-sm text-emerald-700" role="status">{notice}</p> : null}

      <div className="rounded-xl bg-slate-50 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">What the client said</p>
        {d.body ? <p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{d.body}</p> : null}
        {d.transcript ? (
          <p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">
            <Mic className="mr-1 inline h-3.5 w-3.5 text-slate-500" aria-label="Voice note" />
            {d.transcript}
          </p>
        ) : null}
        {d.hasAudio ? <audio controls preload="none" src={`/api/client-requests/${d.id}/audio`} className="mt-2 h-9 w-full max-w-md" /> : null}
        {d.language ? <p className="mt-1 text-xs text-slate-500">Language: {languageLabel[d.language] ?? d.language}</p> : null}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            AI reading {d.aiStatus === "DONE" ? "" : d.aiStatus === "PENDING" ? "(in progress)" : "(not run: keyword guess)"}
          </p>
          <button
            disabled={busy}
            onClick={() => void run("AI read it again", () => api<Resolved>(`/api/client-requests/${d.id}/triage`, { method: "POST" }))}
            className={`${button} inline-flex items-center gap-1`}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Run AI again
          </button>
        </div>
        {d.aiError && d.aiStatus !== "DONE" ? <p className="text-xs text-amber-700">{d.aiError}</p> : null}
        <div className="flex flex-wrap gap-2">
          <label className="text-xs text-slate-600">
            Type{" "}
            <select value={d.kind} disabled={busy} onChange={(e) => void patch({ kind: e.target.value })} className={field}>
              {requestKinds.map((k) => (
                <option key={k} value={k}>
                  {requestKindLabels[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-slate-600">
            Priority{" "}
            <select value={d.priority} disabled={busy} onChange={(e) => void patch({ priority: e.target.value })} className={field}>
              {requestPriorities.map((p) => (
                <option key={p} value={p}>
                  {requestPriorityLabels[p]}
                </option>
              ))}
            </select>
          </label>
          {d.aiDetails?.area ? <span className="self-center text-xs text-slate-500">Area: {d.aiDetails.area}</span> : null}
        </div>
        {d.summary ? <p className="whitespace-pre-wrap text-sm text-slate-800">{d.summary}</p> : null}
        {d.aiDetails?.steps?.length ? (
          <div>
            <p className="text-xs font-medium text-slate-600">Steps to reproduce</p>
            <ol className="ml-5 list-decimal text-sm text-slate-800">
              {d.aiDetails.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
        ) : null}
        {d.aiDetails?.acceptance?.length ? (
          <div>
            <p className="text-xs font-medium text-slate-600">Done when</p>
            <ul className="ml-5 list-disc text-sm text-slate-800">
              {d.aiDetails.acceptance.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {d.aiReply ? <p className="text-xs text-slate-500">Reply shown to the client: “{d.aiReply}”</p> : null}
      </div>

      <div className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-3">
        <label className="text-xs text-slate-600">
          Developer
          <select value={d.assigneeUserId ?? ""} disabled={busy || !isOpen} onChange={(e) => void patch({ assigneeUserId: e.target.value }, "Assigned")} className={`${field} mt-1 block`}>
            <option value="">Unassigned</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          Project
          <select value={d.projectId ?? ""} disabled={busy} onChange={(e) => void patch({ projectId: e.target.value })} className={`${field} mt-1 block`}>
            <option value="">Not set</option>
            {d.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {isOpen && d.status !== "IN_PROGRESS" ? (
          <button disabled={busy} onClick={() => void patch({ status: "IN_PROGRESS" }, "Marked in progress")} className={button}>
            Start work
          </button>
        ) : null}
      </div>

      {isOpen ? (
        <div className="rounded-xl border border-slate-200 p-3">
          {d.taskId && d.projectId ? (
            <p className="text-sm text-slate-700">
              On the task board of{" "}
              <Link href={`/projects/${d.projectId}`} className="font-medium underline">
                {d.projectName ?? "the project"}
              </Link>
              .
            </p>
          ) : d.projects.length === 0 ? (
            <p className="text-xs text-slate-500">This client has no project yet, so it cannot go on a task board.</p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-slate-600">
                Put on the task board of
                <select value={boardProject} onChange={(e) => setBoardProject(e.target.value)} className={`${field} mt-1 block`}>
                  {d.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-600">
                Due
                <input type="date" value={boardDue} onChange={(e) => setBoardDue(e.target.value)} className={`${field} mt-1 block`} />
              </label>
              <button
                disabled={busy || !boardProject}
                onClick={() =>
                  void run("Added to the task board", () =>
                    api<Resolved>(`/api/client-requests/${d.id}/task`, { method: "POST", ...jsonBody({ projectId: boardProject, dueDate: boardDue || null }) })
                  )
                }
                className={button}
              >
                Send to task board
              </button>
            </div>
          )}
        </div>
      ) : null}

      <div className="space-y-2 border-t border-slate-100 pt-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Timeline</p>
        <ol className="space-y-2">
          {d.events.map((e) => (
            <li key={e.id} className="text-xs text-slate-600">
              <span className="font-medium text-slate-800">{e.authorName || e.authorRole}</span> · {when(e.createdAt)}
              {e.toStatus ? ` · ${requestStatusLabels[e.toStatus as RequestStatus] ?? e.toStatus}` : ""}
              {e.public ? <span className="ml-1 rounded bg-sky-50 px-1 text-[10px] text-sky-700">client sees</span> : null}
              {e.body ? <span className="block whitespace-pre-wrap text-sm text-slate-800">{e.body}</span> : null}
            </li>
          ))}
        </ol>
        <textarea rows={2} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" className={`${field} block w-full`} aria-label="Note" />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1 text-xs text-slate-600">
            <input type="checkbox" checked={notePublic} onChange={(e) => setNotePublic(e.target.checked)} /> Show to the client
          </label>
          <button
            disabled={busy || !note.trim()}
            onClick={async () => {
              if (await run("Note added", () => api<Resolved>(`/api/client-requests/${d.id}/notes`, { method: "POST", ...jsonBody({ body: note, public: notePublic }) }))) setNote("");
            }}
            className={button}
          >
            Add note
          </button>
        </div>
      </div>

      {isOpen ? (
        <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">Resolve and tell the client</p>
          <textarea
            rows={3}
            value={resolution}
            maxLength={4000}
            onChange={(e) => setResolution(e.target.value)}
            placeholder="What was done, in words the client understands"
            className={`${field} block w-full`}
            aria-label="Resolution note"
          />
          <div className="flex flex-wrap items-center gap-3">
            <select value={outcome} onChange={(e) => setOutcome(e.target.value as "RESOLVED" | "WONT_DO")} className={field} aria-label="Outcome">
              <option value="RESOLVED">Resolved</option>
              <option value="WONT_DO">Not planned</option>
            </select>
            <label className="flex items-center gap-1 text-xs text-slate-600">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Email the client
            </label>
            <button
              disabled={busy || !resolution.trim()}
              onClick={async () => {
                const label = outcome === "RESOLVED" ? "Resolved" : "Marked not planned";
                const done = await run(label, () => api<Resolved>(`/api/client-requests/${d.id}/resolve`, { method: "POST", ...jsonBody({ outcome, note: resolution, notify }) }));
                if (done) setResolution("");
              }}
              className={primary}
            >
              {outcome === "RESOLVED" ? "Resolve" : "Close as not planned"}
            </button>
          </div>
        </div>
      ) : d.resolutionNote ? (
        <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{d.resolutionNote}</p>
      ) : null}
    </div>
  );
}
