"use client";

import { Bot, Mic, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import {
  isOpenRequest,
  requestKindLabels,
  requestKindValues,
  requestLanguageLabels,
  requestLanguageValues,
  requestPriorityValues,
  requestStatusLabels,
  type RequestKind,
  type RequestLanguage,
  type RequestStatus,
} from "@/lib/schemas/client-requests";
import { kindStyle, priorityStyle, statusStyle } from "./request-inbox";

type Detail = {
  id: string;
  refLabel: string;
  companyId: string;
  companyName: string;
  projectId: string | null;
  projectName: string | null;
  channel: string;
  message: string;
  transcript: string | null;
  hasAudio: boolean;
  audioSeconds: number | null;
  kind: string;
  priority: string;
  language: string | null;
  title: string;
  summary: string;
  triagedBy: string | null;
  aiChecked: boolean;
  triage: { confidence?: number; questions?: string[]; area?: string; fallbackReason?: string | null } | null;
  status: string;
  assigneeUserId: string | null;
  assigneeFreelancerId: string | null;
  assignee: string | null;
  taskId: string | null;
  resolution: string | null;
  submittedByName: string;
  createdAt: string;
  projects: { id: string; name: string }[];
  events: { id: string; kind: string; status: string | null; body: string; internal: boolean; authorRole: string; authorName: string; createdAt: string }[];
};
type Person = { id: string; name: string };

const input = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900";
const label = "block text-xs text-slate-500";
const btn = "rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50";
const card = "rounded-xl border border-slate-200 bg-white p-4";
const time = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

function eventText(e: Detail["events"][number]) {
  const status = e.status ? (requestStatusLabels[e.status as RequestStatus] ?? e.status) : "";
  switch (e.kind) {
    case "CREATED":
      return e.body ? `Sent: ${e.body}` : "Sent a voice note";
    case "STATUS":
      return [status, e.body].filter(Boolean).join(": ");
    case "REOPENED":
      return `Client says it is still a problem: ${e.body}`;
    case "CLOSED":
      return `Client confirmed the fix. ${e.body === "Confirmed fixed." ? "" : e.body}`;
    case "RESOLVED":
      return `Resolved: ${e.body}`;
    case "DECLINED":
      return `Declined: ${e.body}`;
    default:
      return e.body;
  }
}

/** One client request for the team: what the client said, the AI triage, who is on it, and the conversation. */
export function RequestDetail({ id }: { id: string }) {
  const [d, setD] = useState<Detail | null>(null);
  const [staff, setStaff] = useState<Person[]>([]);
  const [freelancers, setFreelancers] = useState<Person[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [triage, setTriage] = useState({ kind: "", priority: "", language: "", title: "", summary: "" });
  const [transcript, setTranscript] = useState("");
  const [projectId, setProjectId] = useState("");
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);
  const [resolution, setResolution] = useState("");
  const [declineReason, setDeclineReason] = useState("");
  const [showDecline, setShowDecline] = useState(false);

  const adopt = useCallback((next: Detail) => {
    setD(next);
    setTriage({ kind: next.kind, priority: next.priority, language: next.language ?? "EN", title: next.title, summary: next.summary });
    setTranscript(next.transcript ?? "");
    setProjectId(next.projectId ?? "");
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      api<Detail>(`/api/requests/${id}`)
        .then(adopt)
        .catch((e) => setError(e instanceof Error ? e.message : "Could not load the request"));
      api<Person[]>("/api/staff")
        .then(setStaff)
        .catch(() => undefined);
      api<{ id: string; freelancer: string }[]>("/api/freelancers")
        .then((rows) => setFreelancers(rows.map((r) => ({ id: r.id, name: r.freelancer }))))
        .catch(() => undefined);
    }, 0);
    return () => clearTimeout(t);
  }, [id, adopt]);

  async function act(path: string, body?: unknown, method = "POST") {
    setBusy(true);
    setError("");
    try {
      const next = await api<Detail>(`/api/requests/${id}${path}`, { method, ...(body === undefined ? {} : jsonBody(body)) });
      adopt(next);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!d) return error ? <p className="text-sm text-rose-600">{error}</p> : <p className="text-sm text-slate-500">Loading…</p>;

  const open = isOpenRequest(d.status);
  const assignValue = d.assigneeUserId ? `u:${d.assigneeUserId}` : d.assigneeFreelancerId ? `f:${d.assigneeFreelancerId}` : "";
  const questions = d.triage?.questions ?? [];

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/requests" className="text-sky-700 hover:underline">
          ← All requests
        </Link>
      </p>

      <div className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              <span className="mr-2 font-mono text-sm text-slate-500">{d.refLabel}</span>
              {d.title || "Untitled request"}
            </h2>
            <p className="text-sm text-slate-500">
              <Link href={`/crm/${d.companyId}`} className="text-sky-700 hover:underline">
                {d.companyName}
              </Link>
              {d.projectName ? ` · ${d.projectName}` : ""} · from {d.submittedByName || "the client"} · {time(d.createdAt)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 text-xs ring-1 ${kindStyle[d.kind] ?? ""}`}>{requestKindLabels[d.kind as RequestKind] ?? d.kind}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs ${priorityStyle[d.priority] ?? ""}`}>{d.priority.toLowerCase()}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs ${statusStyle[d.status] ?? ""}`}>{requestStatusLabels[d.status as RequestStatus] ?? d.status}</span>
          </div>
        </div>
      </div>

      {error ? (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <section className={card}>
            <h3 className="text-sm font-semibold text-slate-900">What the client said</h3>
            {d.message ? <p className="mt-2 whitespace-pre-line text-sm text-slate-800">{d.message}</p> : null}
            {d.hasAudio ? (
              <div className="mt-3">
                <p className="flex items-center gap-1 text-xs text-slate-500">
                  <Mic className="h-3.5 w-3.5" aria-hidden /> Voice note{d.audioSeconds ? ` (${d.audioSeconds}s)` : ""}
                </p>
                <audio controls preload="none" src={`/api/requests/${d.id}/audio`} className="mt-1 h-10 w-full max-w-md" />
              </div>
            ) : null}
            {d.channel === "VOICE" ? (
              <>
                <label className={`${label} mt-3`}>
                  Transcript {d.transcript ? "(from the client's browser; correct it if needed)" : "(none yet: listen and type what the client said)"}
                  <textarea rows={3} value={transcript} onChange={(e) => setTranscript(e.target.value)} className={input} />
                </label>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    disabled={busy || transcript === (d.transcript ?? "")}
                    onClick={() => void act("", { transcript }, "PATCH")}
                    className={`${btn} border border-slate-300 bg-white text-slate-800`}
                  >
                    Save transcript
                  </button>
                </div>
              </>
            ) : null}
          </section>

          <section className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Bot className="h-4 w-4" aria-hidden /> Triage
              </h3>
              <span className="text-xs text-slate-500">
                {d.aiChecked ? `By ${d.triagedBy === "TEAM" ? "the team" : d.triagedBy}` : "Filed by keywords: check it"}
                {typeof d.triage?.confidence === "number" && d.triagedBy !== "TEAM" ? ` · ${Math.round(d.triage.confidence * 100)}% sure` : ""}
                {d.language ? ` · ${requestLanguageLabels[d.language as RequestLanguage] ?? d.language}` : ""}
              </span>
            </div>
            {d.triage?.fallbackReason ? <p className="mt-1 text-xs text-amber-700">{d.triage.fallbackReason}</p> : null}
            {questions.length > 0 ? (
              <div className="mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
                <p className="text-xs font-medium uppercase tracking-wide">Ask the client</p>
                <ul className="mt-1 list-disc pl-5">
                  {questions.map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {d.triage?.area ? <p className="mt-2 text-xs text-slate-500">Area: {d.triage.area}</p> : null}
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <label className={label}>
                Kind
                <select value={triage.kind} onChange={(e) => setTriage({ ...triage, kind: e.target.value })} className={input}>
                  {requestKindValues.map((k) => (
                    <option key={k} value={k}>
                      {requestKindLabels[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Priority
                <select value={triage.priority} onChange={(e) => setTriage({ ...triage, priority: e.target.value })} className={input}>
                  {requestPriorityValues.map((p) => (
                    <option key={p} value={p}>
                      {p.toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Language
                <select value={triage.language} onChange={(e) => setTriage({ ...triage, language: e.target.value })} className={input}>
                  {requestLanguageValues.map((l) => (
                    <option key={l} value={l}>
                      {requestLanguageLabels[l]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className={`${label} mt-3`}>
              Title
              <input value={triage.title} maxLength={200} onChange={(e) => setTriage({ ...triage, title: e.target.value })} className={input} />
            </label>
            <label className={`${label} mt-3`}>
              Summary for the developer (the client sees it as &quot;What we understood&quot;)
              <textarea rows={4} value={triage.summary} onChange={(e) => setTriage({ ...triage, summary: e.target.value })} className={input} />
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              <button disabled={busy || !triage.title.trim()} onClick={() => void act("", triage, "PATCH")} className={`${btn} bg-slate-900 text-white`}>
                Save triage
              </button>
              <button
                disabled={busy || (!d.message && !d.transcript)}
                onClick={() => void act("/retriage")}
                className={`${btn} inline-flex items-center gap-1 border border-slate-300 bg-white text-slate-800`}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Run AI triage again
              </button>
            </div>
          </section>

          <section className={card}>
            <h3 className="text-sm font-semibold text-slate-900">Conversation and history</h3>
            <ol className="mt-3 space-y-2">
              {d.events.map((e) => (
                <li key={e.id} className={`rounded-lg px-3 py-2 text-sm ${e.internal ? "bg-amber-50" : e.authorRole === "CLIENT" ? "bg-sky-50" : "bg-slate-50"}`}>
                  <p className="text-xs text-slate-500">
                    <span className="font-medium text-slate-700">{e.authorRole === "CLIENT" ? `${e.authorName} (client)` : e.authorName}</span> · {time(e.createdAt)}
                    {e.internal ? " · internal" : ""}
                  </p>
                  <p className="whitespace-pre-line text-slate-800">{eventText(e)}</p>
                </li>
              ))}
            </ol>
            <div className="mt-3 space-y-2">
              <textarea
                rows={2}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder={internal ? "Internal note (the client never sees it)" : "Reply to the client"}
                className={input}
                aria-label="Message"
              />
              <div className="flex flex-wrap items-center gap-3">
                <button
                  disabled={busy || !reply.trim()}
                  onClick={async () => {
                    if (await act("/message", { body: reply.trim(), internal })) setReply("");
                  }}
                  className={`${btn} bg-slate-900 text-white`}
                >
                  {internal ? "Add note" : "Send to client"}
                </button>
                <label className="flex items-center gap-1.5 text-xs text-slate-600">
                  <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note
                </label>
              </div>
            </div>
          </section>
        </div>

        <div className="space-y-4">
          <section className={card}>
            <h3 className="text-sm font-semibold text-slate-900">Who is on it</h3>
            <label className={`${label} mt-2`}>
              Assigned to
              <select
                value={assignValue}
                disabled={busy || !open}
                onChange={(e) => {
                  const v = e.target.value;
                  void act("/assign", { assigneeUserId: v.startsWith("u:") ? v.slice(2) : null, assigneeFreelancerId: v.startsWith("f:") ? v.slice(2) : null });
                }}
                className={input}
              >
                <option value="">Nobody</option>
                {staff.length ? (
                  <optgroup label="Team">
                    {staff.map((s) => (
                      <option key={s.id} value={`u:${s.id}`}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {freelancers.length ? (
                  <optgroup label="Freelancers">
                    {freelancers.map((f) => (
                      <option key={f.id} value={`f:${f.id}`}>
                        {f.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
            {d.assigneeFreelancerId ? <p className="mt-1 text-xs text-slate-500">The freelancer sees it on their page and can resolve it there.</p> : null}

            <label className={`${label} mt-3`}>
              Project
              <select
                value={projectId}
                disabled={busy || !!d.taskId}
                onChange={(e) => {
                  setProjectId(e.target.value);
                  void act("", { projectId: e.target.value || null }, "PATCH");
                }}
                className={input}
              >
                <option value="">Not set</option>
                {d.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {d.taskId && d.projectId ? (
              <p className="mt-2 text-xs">
                On the task board:{" "}
                <Link href={`/projects/${d.projectId}`} className="text-sky-700 hover:underline">
                  open the project
                </Link>
              </p>
            ) : open ? (
              <button disabled={busy || !projectId} onClick={() => void act("/task", { projectId })} className={`${btn} mt-2 border border-slate-300 bg-white text-slate-800`}>
                Send to task board
              </button>
            ) : null}
          </section>

          <section className={card}>
            <h3 className="text-sm font-semibold text-slate-900">Progress</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {d.status === "NEW" ? (
                <button disabled={busy} onClick={() => void act("/status", { status: "TRIAGED" })} className={`${btn} border border-slate-300 bg-white text-slate-800`}>
                  Mark reviewed
                </button>
              ) : null}
              {d.status === "NEW" || d.status === "TRIAGED" || d.status === "ASSIGNED" || d.status === "RESOLVED" ? (
                <button disabled={busy} onClick={() => void act("/status", { status: "IN_PROGRESS" })} className={`${btn} bg-blue-600 text-white`}>
                  {d.status === "RESOLVED" ? "Back to work" : "Start work"}
                </button>
              ) : null}
              {d.status === "DECLINED" ? (
                <button disabled={busy} onClick={() => void act("/status", { status: "TRIAGED" })} className={`${btn} border border-slate-300 bg-white text-slate-800`}>
                  Reopen
                </button>
              ) : null}
            </div>

            {open ? (
              <div className="mt-3 space-y-2">
                <label className={label}>
                  What was done (the client sees this and is asked to confirm)
                  <textarea rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} className={input} />
                </label>
                <button
                  disabled={busy || !resolution.trim()}
                  onClick={async () => {
                    if (await act("/resolve", { resolution: resolution.trim() })) setResolution("");
                  }}
                  className={`${btn} bg-emerald-700 text-white`}
                >
                  Resolve and tell the client
                </button>
                {showDecline ? (
                  <div className="space-y-2 border-t border-slate-100 pt-2">
                    <label className={label}>
                      Why not (shown to the client)
                      <textarea rows={2} value={declineReason} onChange={(e) => setDeclineReason(e.target.value)} className={input} />
                    </label>
                    <button
                      disabled={busy || !declineReason.trim()}
                      onClick={async () => {
                        if (await act("/decline", { reason: declineReason.trim() })) setShowDecline(false);
                      }}
                      className={`${btn} border border-rose-300 bg-white text-rose-700`}
                    >
                      Decline
                    </button>
                  </div>
                ) : (
                  <button onClick={() => setShowDecline(true)} className="block text-xs text-slate-500 hover:text-rose-700">
                    Decline this request…
                  </button>
                )}
              </div>
            ) : d.resolution ? (
              <p className="mt-3 rounded-lg bg-emerald-50 p-2 text-sm text-emerald-900">{d.resolution}</p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
