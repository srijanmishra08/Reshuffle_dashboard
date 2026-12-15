"use client";

import Link from "next/link";
import { Mic, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import { pollWhileVisible } from "@/lib/poll";
import {
  requestLanguageLabels,
  requestPriorities,
  requestPriorityLabels,
  requestStatuses,
  requestStatusLabels,
  requestTypeLabels,
  requestTypes,
  type RequestPriority,
  type RequestStatus,
  type RequestType,
} from "@/lib/schemas/client-requests";
import { useStaff } from "@/lib/use-staff";

type Row = {
  id: string;
  companyId: string;
  companyName: string;
  projectName: string | null;
  channel: string;
  title: string;
  type: string;
  priority: string;
  status: string;
  language: string | null;
  aiStatus: string;
  assigneeName: string | null;
  taskId: string | null;
  submittedByName: string | null;
  createdAt: string;
};
type Counts = { open: number; new: number; urgent: number };
type Update = {
  id: string;
  authorRole: string;
  authorName: string | null;
  kind: string;
  fromStatus: string | null;
  toStatus: string | null;
  body: string | null;
  internal: boolean;
  createdAt: string;
};
type Detail = Omit<Row, "assigneeName"> & {
  projectId: string | null;
  clientText: string | null;
  transcript: string | null;
  transcriptSource: string | null;
  hasAudio: boolean;
  audioSeconds: number | null;
  summary: string | null;
  details: {
    affectedArea?: string;
    stepsToReproduce?: string[];
    expectedResult?: string;
    acceptanceCriteria?: string[];
    englishTranslation?: string;
  } | null;
  aiModel: string | null;
  aiError: string | null;
  assigneeUserId: string | null;
  resolutionNote: string | null;
  assignee: { id: string; name: string } | null;
  task: { id: string; title: string; status: string; projectId: string; assigneeName: string | null } | null;
  clientProjects: { id: string; name: string; status: string }[];
  updates: Update[];
};

const input = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900";
const label = "block text-xs text-slate-500";
const button = "rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50";

const when = (value: string) =>
  new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

const priorityTone: Record<string, string> = {
  URGENT: "bg-red-100 text-red-800",
  HIGH: "bg-orange-100 text-orange-800",
  NORMAL: "bg-slate-100 text-slate-700",
  LOW: "bg-slate-50 text-slate-500",
};
const statusTone: Record<string, string> = {
  NEW: "bg-violet-100 text-violet-800",
  ACKNOWLEDGED: "bg-sky-100 text-sky-800",
  IN_PROGRESS: "bg-amber-100 text-amber-800",
  RESOLVED: "bg-emerald-100 text-emerald-800",
  CLOSED: "bg-emerald-50 text-emerald-700",
  DECLINED: "bg-rose-100 text-rose-800",
};
const Badge = ({ tone, children }: { tone: string; children: React.ReactNode }) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{children}</span>;

const typeLabel = (t: string) => requestTypeLabels[t as RequestType] ?? t;
const statusLabel = (s: string) => requestStatusLabels[s as RequestStatus] ?? s;

/** The team's desk for client requests: a filterable list on the left, the selected request on the right. */
export function RequestDesk({ initialOpen = "" }: { initialOpen?: string }) {
  const [status, setStatus] = useState("OPEN");
  const [type, setType] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [counts, setCounts] = useState<Counts>({ open: 0, new: 0, urgent: 0 });
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(initialOpen);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ status });
    if (type) params.set("type", type);
    if (q.trim()) params.set("q", q.trim());
    try {
      const data = await api<{ rows: Row[]; counts: Counts }>(`/api/client-requests?${params}`);
      setRows(data.rows);
      setCounts(data.counts);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load requests");
    }
  }, [status, type, q]);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const stop = pollWhileVisible(() => void load(), 45_000);
    return () => {
      window.clearTimeout(first);
      stop();
    };
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Tile label="Open" value={counts.open} />
        <Tile label="New, not yet picked up" value={counts.new} tone={counts.new > 0 ? "text-violet-700" : undefined} />
        <Tile label="Urgent" value={counts.urgent} tone={counts.urgent > 0 ? "text-red-700" : undefined} />
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <label className={label}>
          Show
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={input}>
            <option value="OPEN">Open</option>
            {requestStatuses.map((s) => (
              <option key={s} value={s}>
                {requestStatusLabels[s]}
              </option>
            ))}
            <option value="ALL">All</option>
          </select>
        </label>
        <label className={label}>
          Type
          <select value={type} onChange={(e) => setType(e.target.value)} className={input}>
            <option value="">Any</option>
            {requestTypes.map((t) => (
              <option key={t} value={t}>
                {requestTypeLabels[t]}
              </option>
            ))}
          </select>
        </label>
        <label className={`${label} min-w-48 flex-1`}>
          Search
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Client, title or words in the message" className={input} />
        </label>
      </div>

      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="rounded-xl border border-slate-200 bg-white">
          {rows === null ? <p className="p-4 text-sm text-slate-500">Loading...</p> : null}
          {rows && rows.length === 0 ? <p className="p-4 text-sm text-slate-500">No requests here. Clients send them from their portal.</p> : null}
          <ul className="divide-y divide-slate-100">
            {(rows ?? []).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(r.id)}
                  className={`block w-full px-4 py-3 text-left hover:bg-slate-50 ${openId === r.id ? "bg-slate-50" : ""}`}
                  aria-current={openId === r.id}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={priorityTone[r.priority] ?? priorityTone.NORMAL}>{requestPriorityLabels[r.priority as RequestPriority] ?? r.priority}</Badge>
                    <Badge tone="bg-slate-100 text-slate-700">{typeLabel(r.type)}</Badge>
                    <Badge tone={statusTone[r.status] ?? statusTone.NEW}>{statusLabel(r.status)}</Badge>
                    {r.aiStatus !== "DONE" ? <Badge tone="bg-yellow-100 text-yellow-800">{r.aiStatus === "PENDING" ? "Triage running" : "Needs triage"}</Badge> : null}
                    {r.channel === "VOICE" ? <Mic className="h-3.5 w-3.5 text-slate-500" aria-label="Voice note" /> : null}
                  </div>
                  <p className="mt-1 text-sm font-medium text-slate-900">{r.title}</p>
                  <p className="text-xs text-slate-500">
                    {r.companyName}
                    {r.projectName ? ` · ${r.projectName}` : ""} · {when(r.createdAt)}
                    {r.assigneeName ? ` · ${r.assigneeName}` : " · unassigned"}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div>
          {openId ? (
            <RequestPanel key={openId} id={openId} onChanged={() => void load()} />
          ) : (
            <p className="rounded-xl border border-dashed border-slate-300 p-6 text-sm text-slate-500">Pick a request to read it, assign it and reply to the client.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function Tile({ label: text, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-xs uppercase tracking-wide text-slate-500">{text}</p>
      <p className={`mt-1 text-2xl font-bold ${tone ?? "text-slate-900"}`}>{value}</p>
    </div>
  );
}

function RequestPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [internal, setInternal] = useState(false);
  const [nextStatus, setNextStatus] = useState("");
  const [freelancers, setFreelancers] = useState<{ id: string; freelancer: string }[]>([]);
  const [taskProject, setTaskProject] = useState("");
  const [taskAssignee, setTaskAssignee] = useState("");
  const { staff } = useStaff();

  const load = useCallback(async () => {
    try {
      const d = await api<Detail>(`/api/client-requests/${id}`);
      setDetail(d);
      setTaskProject((current) => current || d.projectId || d.clientProjects[0]?.id || "");
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the request");
    }
  }, [id]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
      api<{ id: string; freelancer: string }[]>("/api/freelancers")
        .then(setFreelancers)
        .catch(() => setFreelancers([]));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = (await action()) as { emailed?: boolean } | undefined;
      setNotice(result?.emailed ? `${done} The client was emailed.` : done);
      await load();
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>, done: string) => run(() => api(`/api/client-requests/${id}`, { method: "PATCH", ...jsonBody(body) }), done);

  async function sendUpdate() {
    if (nextStatus && nextStatus !== detail?.status) {
      const closingNow = nextStatus === "RESOLVED" || nextStatus === "DECLINED";
      const done = await patch({ status: nextStatus, note: note.trim() || undefined, internal: internal && !closingNow }, `Moved to ${statusLabel(nextStatus)}.`);
      if (done) {
        setNote("");
        setNextStatus("");
      }
    } else if (note.trim()) {
      const done = await run(
        () => api(`/api/client-requests/${id}/notes`, { method: "POST", ...jsonBody({ body: note.trim(), internal }) }),
        internal ? "Internal note added." : "Note sent to the client."
      );
      if (done) setNote("");
    }
  }

  if (error && !detail) return <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>;
  if (!detail) return <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">Loading...</p>;

  const d = detail;
  const steps = d.details?.stepsToReproduce ?? [];
  const criteria = d.details?.acceptanceCriteria ?? [];
  const closing = nextStatus === "RESOLVED" || nextStatus === "DECLINED";

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={priorityTone[d.priority] ?? priorityTone.NORMAL}>{requestPriorityLabels[d.priority as RequestPriority] ?? d.priority}</Badge>
          <Badge tone="bg-slate-100 text-slate-700">{typeLabel(d.type)}</Badge>
          <Badge tone={statusTone[d.status] ?? statusTone.NEW}>{statusLabel(d.status)}</Badge>
          {d.language ? <Badge tone="bg-slate-50 text-slate-600">{requestLanguageLabels[d.language] ?? d.language}</Badge> : null}
        </div>
        <h2 className="mt-2 text-lg font-semibold text-slate-900">{d.title}</h2>
        <p className="text-xs text-slate-500">
          <Link href={`/crm/${d.companyId}`} className="hover:underline">
            {d.companyName}
          </Link>
          {d.projectName ? ` · ${d.projectName}` : ""}
          {d.submittedByName ? ` · sent by ${d.submittedByName}` : ""} · {when(d.createdAt)}
        </p>
      </div>

      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
      {notice ? <p className="text-sm text-emerald-700" role="status">{notice}</p> : null}

      <section className="space-y-2 rounded-lg bg-slate-50 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">What the client said</h3>
        {d.clientText ? <p className="whitespace-pre-wrap text-sm text-slate-900">{d.clientText}</p> : null}
        {d.hasAudio ? <audio controls preload="none" src={`/api/client-requests/${id}/audio`} className="h-9 max-w-full" /> : null}
        {d.transcript ? (
          <p className="text-sm text-slate-700">
            <span className="text-xs text-slate-500">Transcript ({d.transcriptSource === "SERVER" ? "speech-to-text" : "client's browser"}): </span>
            {d.transcript}
          </p>
        ) : d.channel === "VOICE" ? (
          <p className="text-xs text-slate-500">No transcript. Listen to the voice note.</p>
        ) : null}
        {d.details?.englishTranslation && d.language && d.language !== "en" ? (
          <p className="text-sm text-slate-700">
            <span className="text-xs text-slate-500">In English: </span>
            {d.details.englishTranslation}
          </p>
        ) : null}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">For the developer</h3>
          <button
            type="button"
            className={`${button} flex items-center gap-1`}
            disabled={busy}
            onClick={() => void run(() => api(`/api/client-requests/${id}/triage`, { method: "POST" }), "Triage ran again.")}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden /> {d.aiStatus === "DONE" ? "Re-run AI triage" : "Run AI triage"}
          </button>
        </div>
        {d.aiStatus !== "DONE" ? (
          <p className="rounded-lg bg-yellow-50 px-3 py-2 text-xs text-yellow-800">{d.aiStatus === "PENDING" ? "Triage is running. Refresh in a moment." : (d.aiError ?? "Not triaged yet.")}</p>
        ) : null}
        {d.summary ? <p className="whitespace-pre-wrap text-sm text-slate-900">{d.summary}</p> : null}
        {d.details?.affectedArea ? <p className="text-xs text-slate-600">Area: {d.details.affectedArea}</p> : null}
        {steps.length ? (
          <div>
            <p className="text-xs font-medium text-slate-600">Steps to reproduce</p>
            <ol className="ml-5 list-decimal text-sm text-slate-800">
              {steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
        ) : null}
        {d.details?.expectedResult ? (
          <p className="text-sm text-slate-800">
            <span className="text-xs font-medium text-slate-600">Expected: </span>
            {d.details.expectedResult}
          </p>
        ) : null}
        {criteria.length ? (
          <div>
            <p className="text-xs font-medium text-slate-600">Done when</p>
            <ul className="ml-5 list-disc text-sm text-slate-800">
              {criteria.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {d.aiModel ? <p className="text-[11px] text-slate-400">Triaged by {d.aiModel}. Check it before acting on it.</p> : null}
      </section>

      <section className="grid gap-3 sm:grid-cols-3">
        <label className={label}>
          Type
          <select value={d.type} disabled={busy} onChange={(e) => void patch({ type: e.target.value }, "Type changed.")} className={input}>
            {requestTypes.map((t) => (
              <option key={t} value={t}>
                {requestTypeLabels[t]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Priority
          <select value={d.priority} disabled={busy} onChange={(e) => void patch({ priority: e.target.value }, "Priority changed.")} className={input}>
            {requestPriorities.map((p) => (
              <option key={p} value={p}>
                {requestPriorityLabels[p]}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Owner on the team
          <select value={d.assigneeUserId ?? ""} disabled={busy} onChange={(e) => void patch({ assigneeUserId: e.target.value || null }, "Owner changed.")} className={input}>
            <option value="">Nobody yet</option>
            {staff.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="space-y-2 rounded-lg border border-slate-200 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Development task</h3>
        {d.task ? (
          <p className="text-sm text-slate-800">
            <Link href={`/projects/${d.task.projectId}`} className="font-medium text-sky-700 hover:underline">
              {d.task.title}
            </Link>{" "}
            · {d.task.status.replace("_", " ").toLowerCase()}
            {d.task.assigneeName ? ` · ${d.task.assigneeName}` : ""}
          </p>
        ) : d.clientProjects.length === 0 ? (
          <p className="text-xs text-slate-500">This client has no project yet. Create one on the Projects page to put this on a task board.</p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className={label}>
              Project
              <select value={taskProject} onChange={(e) => setTaskProject(e.target.value)} className={input}>
                {d.clientProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Developer (freelancer)
              <select value={taskAssignee} onChange={(e) => setTaskAssignee(e.target.value)} className={input}>
                <option value="">Not assigned</option>
                {freelancers.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.freelancer}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={primary}
              disabled={busy || !taskProject}
              onClick={() =>
                void run(
                  () => api(`/api/client-requests/${id}/task`, { method: "POST", ...jsonBody({ projectId: taskProject, assigneeId: taskAssignee || null }) }),
                  "Task added to the project board."
                )
              }
            >
              Create task
            </button>
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-lg border border-slate-200 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Update the client</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className={label}>
            Move to
            <select value={nextStatus} onChange={(e) => setNextStatus(e.target.value)} className={input}>
              <option value="">Keep {statusLabel(d.status)}</option>
              {requestStatuses
                .filter((s) => s !== d.status)
                .map((s) => (
                  <option key={s} value={s}>
                    {requestStatusLabels[s]}
                  </option>
                ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 pb-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={internal && !closing} disabled={closing} onChange={(e) => setInternal(e.target.checked)} />
            Internal (team only)
          </label>
        </div>
        <textarea
          rows={3}
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
          aria-label="Note"
          placeholder={
            nextStatus === "RESOLVED" ? "What was fixed or built, and anything the client should do now" : nextStatus === "DECLINED" ? "Why this will not be done" : "A note for the client (or the team, if internal)"
          }
          className={input}
        />
        <button type="button" className={primary} disabled={busy || (!note.trim() && !nextStatus)} onClick={() => void sendUpdate()}>
          {nextStatus ? `Move to ${statusLabel(nextStatus)}` : internal ? "Add internal note" : "Send to client"}
        </button>
        {d.resolutionNote ? <p className="text-xs text-slate-500">Told to the client: {d.resolutionNote}</p> : null}
      </section>

      <section>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">History</h3>
        {d.updates.length === 0 ? <p className="mt-1 text-xs text-slate-500">Nothing yet.</p> : null}
        <ul className="mt-2 space-y-2">
          {d.updates.map((u) => (
            <li key={u.id} className={`rounded-lg px-3 py-2 text-sm ${u.internal ? "border border-dashed border-amber-300 bg-amber-50" : u.authorRole === "CLIENT" ? "bg-slate-50" : "bg-sky-50"}`}>
              <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-medium text-slate-700">{u.authorRole === "SYSTEM" ? "Dashboard" : (u.authorName ?? u.authorRole)}</span>
                <span>{u.authorRole === "CLIENT" ? "Client" : u.authorRole === "SYSTEM" ? "Automatic" : "Team"}</span>
                <span>{when(u.createdAt)}</span>
                {u.toStatus ? <Badge tone={statusTone[u.toStatus] ?? statusTone.NEW}>{statusLabel(u.toStatus)}</Badge> : null}
                {u.internal ? <Badge tone="bg-amber-100 text-amber-800">Internal</Badge> : null}
              </p>
              {u.body ? <p className="mt-0.5 whitespace-pre-wrap text-slate-900">{u.body}</p> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
