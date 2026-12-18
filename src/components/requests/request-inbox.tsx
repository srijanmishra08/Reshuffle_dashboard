"use client";

import { Mic } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { pollWhileVisible } from "@/lib/poll";
import { requestKindLabels, requestKindValues, requestStatusLabels, requestStatusValues, type RequestKind, type RequestStatus } from "@/lib/schemas/client-requests";

type Row = {
  id: string;
  ref: string;
  companyId: string;
  companyName: string;
  projectName: string | null;
  channel: string;
  kind: string;
  priority: string;
  language: string | null;
  title: string;
  status: string;
  aiChecked: boolean;
  assignee: string | null;
  createdAt: string;
};
type ListResponse = { requests: Row[]; counts: Partial<Record<RequestStatus, number>> };

export const priorityStyle: Record<string, string> = {
  URGENT: "bg-rose-600 text-white",
  HIGH: "bg-rose-100 text-rose-800",
  MEDIUM: "bg-amber-100 text-amber-800",
  LOW: "bg-slate-100 text-slate-700",
};
export const kindStyle: Record<string, string> = {
  BUG: "bg-rose-50 text-rose-700 ring-rose-200",
  CHANGE: "bg-sky-50 text-sky-700 ring-sky-200",
  FEATURE: "bg-violet-50 text-violet-700 ring-violet-200",
  MAINTENANCE: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  QUESTION: "bg-slate-50 text-slate-700 ring-slate-200",
};
export const statusStyle: Record<string, string> = {
  NEW: "bg-amber-100 text-amber-900",
  TRIAGED: "bg-sky-100 text-sky-900",
  ASSIGNED: "bg-indigo-100 text-indigo-900",
  IN_PROGRESS: "bg-blue-600 text-white",
  RESOLVED: "bg-emerald-100 text-emerald-900",
  CLOSED: "bg-slate-200 text-slate-700",
  DECLINED: "bg-slate-100 text-slate-500",
};

const age = (iso: string) => {
  const hours = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000);
  return hours < 1 ? "just now" : hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
};

const select = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900";

/** The team's inbox of client requests. Refreshes every 30 seconds while the tab is visible. */
export function RequestInbox() {
  const [status, setStatus] = useState("OPEN");
  const [kind, setKind] = useState("");
  const [assignee, setAssignee] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState("");
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const params = new URLSearchParams({ status });
    if (kind) params.set("kind", kind);
    if (assignee) params.set("assignee", assignee);
    if (q.trim()) params.set("q", q.trim());
    try {
      const next = await api<ListResponse>(`/api/requests?${params}`);
      if (mine === seq.current) {
        setData(next);
        setError("");
      }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : "Could not load requests");
    }
  }, [status, kind, assignee, q]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const stop = pollWhileVisible(() => void load(), 30_000);
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [load]);

  const counts = data?.counts ?? {};
  const waiting = (counts.NEW ?? 0) + (counts.TRIAGED ?? 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        {[
          { label: "Waiting to be picked up", value: waiting, tone: waiting > 0 ? "text-rose-600" : "text-slate-900" },
          { label: "Assigned", value: counts.ASSIGNED ?? 0, tone: "text-slate-900" },
          { label: "Being worked on", value: counts.IN_PROGRESS ?? 0, tone: "text-slate-900" },
          { label: "Resolved, waiting for client", value: counts.RESOLVED ?? 0, tone: "text-emerald-700" },
        ].map((s) => (
          <div key={s.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs uppercase tracking-wide text-slate-500">{s.label}</p>
            <p className={`mt-1 text-2xl font-bold ${s.tone}`}>{s.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={select}>
          <option value="OPEN">Open</option>
          <option value="ALL">All</option>
          {requestStatusValues.map((s) => (
            <option key={s} value={s}>
              {requestStatusLabels[s]}
            </option>
          ))}
        </select>
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} className={select}>
          <option value="">Every kind</option>
          {requestKindValues.map((k) => (
            <option key={k} value={k}>
              {requestKindLabels[k]}
            </option>
          ))}
        </select>
        <select aria-label="Assigned to" value={assignee} onChange={(e) => setAssignee(e.target.value)} className={select}>
          <option value="">Anyone</option>
          <option value="me">Assigned to me</option>
          <option value="unassigned">Not assigned</option>
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, or REQ-12" aria-label="Search" className={`${select} min-w-[12rem] flex-1`} />
      </div>

      {error ? (
        <p className="text-sm text-rose-600" role="alert">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Request</th>
              <th className="px-3 py-2">Client</th>
              <th className="px-3 py-2">Kind</th>
              <th className="px-3 py-2">Priority</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Assigned</th>
              <th className="px-3 py-2">Sent</th>
            </tr>
          </thead>
          <tbody>
            {data === null ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  Loading…
                </td>
              </tr>
            ) : data.requests.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No requests here. Clients send them from their portal.
                </td>
              </tr>
            ) : (
              data.requests.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 hover:bg-slate-50">
                  <td className="px-3 py-2">
                    <Link href={`/requests/${r.id}`} className="font-medium text-slate-900 hover:underline">
                      <span className="mr-2 font-mono text-xs text-slate-500">{r.ref}</span>
                      {r.title}
                    </Link>
                    <span className="ml-2 inline-flex items-center gap-1 text-xs text-slate-400">
                      {r.channel === "VOICE" ? <Mic className="h-3 w-3" aria-label="Voice note" /> : null}
                      {!r.aiChecked ? <span title="Filed by keywords, not checked by AI">· check triage</span> : null}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-700">
                    {r.companyName}
                    {r.projectName ? <span className="block text-xs text-slate-400">{r.projectName}</span> : null}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs ring-1 ${kindStyle[r.kind] ?? kindStyle.QUESTION}`}>{requestKindLabels[r.kind as RequestKind] ?? r.kind}</span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${priorityStyle[r.priority] ?? priorityStyle.LOW}`}>{r.priority.toLowerCase()}</span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs ${statusStyle[r.status] ?? ""}`}>{requestStatusLabels[r.status as RequestStatus] ?? r.status}</span>
                  </td>
                  <td className="px-3 py-2 text-slate-700">{r.assignee ?? <span className="text-slate-400">Nobody</span>}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{age(r.createdAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
