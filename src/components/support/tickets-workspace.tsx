"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import { pollWhileVisible } from "@/lib/poll";
import { ticketKindLabels, ticketLanguageLabels, ticketPriorityLabels, ticketStatusLabels } from "@/lib/schemas/support";
import { useStaff } from "@/lib/use-staff";

type Row = {
  id: string;
  number: number;
  companyId: string;
  companyName: string;
  projectId: string | null;
  projectName: string | null;
  channel: string;
  language: string;
  kind: string;
  priority: string;
  title: string;
  status: string;
  triage: string;
  assigneeId: string | null;
  assigneeName: string | null;
  taskId: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
};
type Update = { id: string; authorRole: string; authorName: string; body: string; internal: boolean; statusFrom: string | null; statusTo: string | null; createdAt: string };
type Detail = Row & {
  message: string;
  summary: string;
  hasAudio: boolean;
  audioSeconds: number | null;
  triageModel: string | null;
  resolution: string | null;
  resolvedAt: string | null;
  createdByEmail: string | null;
  projects: { id: string; name: string }[];
  updates: Update[];
};

const kinds = Object.keys(ticketKindLabels) as (keyof typeof ticketKindLabels)[];
const priorities = Object.keys(ticketPriorityLabels) as (keyof typeof ticketPriorityLabels)[];
const label = <T extends Record<string, string>>(map: T, key: string) => map[key as keyof T] ?? key;

const when = (d: string) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(new Date(d));

const priorityTone: Record<string, string> = {
  URGENT: "bg-red-100 text-red-800",
  HIGH: "bg-amber-100 text-amber-800",
  NORMAL: "bg-slate-100 text-slate-700",
  LOW: "bg-slate-50 text-slate-500",
};
const statusTone: Record<string, string> = {
  NEW: "bg-sky-100 text-sky-800",
  IN_PROGRESS: "bg-amber-100 text-amber-800",
  WAITING_CLIENT: "bg-violet-100 text-violet-800",
  RESOLVED: "bg-emerald-100 text-emerald-800",
  CLOSED: "bg-slate-200 text-slate-700",
};
// The team sees plain status names; "Waiting for you" is the client's wording.
const teamStatus = (s: string) => (s === "WAITING_CLIENT" ? "Waiting on client" : s === "NEW" ? "New" : label(ticketStatusLabels, s));

function Badge({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{children}</span>;
}

/**
 * The developers' queue of client requests: new ones first, most urgent at the top. Open one to see what
 * the client wrote or said, the AI's English summary, and to assign it, put it on the task board,
 * reply, add internal notes, and resolve it with a note the client will read.
 */
export function TicketsWorkspace() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [status, setStatus] = useState("OPEN");
  const [kind, setKind] = useState("");
  const [who, setWho] = useState("");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { staff, currentUserId } = useStaff();

  const load = useCallback(async () => {
    const params = new URLSearchParams({ status });
    if (kind) params.set("kind", kind);
    if (who === "me" && currentUserId) params.set("assigneeId", currentUserId);
    if (who === "none") params.set("assigneeId", "none");
    if (q.trim()) params.set("q", q.trim());
    try {
      setRows(await api<Row[]>(`/api/tickets?${params}`));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load requests");
    }
  }, [status, kind, who, q, currentUserId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
      const fromUrl = new URLSearchParams(window.location.search).get("open");
      if (fromUrl) setOpenId(fromUrl);
    }, 0);
    const stop = pollWhileVisible(() => void load(), 60_000);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [load]);

  const counts = {
    urgent: rows?.filter((r) => r.priority === "URGENT" && r.status !== "RESOLVED" && r.status !== "CLOSED").length ?? 0,
    fresh: rows?.filter((r) => r.status === "NEW").length ?? 0,
    unassigned: rows?.filter((r) => !r.assigneeId && r.status !== "RESOLVED" && r.status !== "CLOSED").length ?? 0,
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Tile label="New" value={counts.fresh} note="Not looked at yet" />
        <Tile label="Urgent" value={counts.urgent} note="Business stopped or money at risk" warn={counts.urgent > 0} />
        <Tile label="Unassigned" value={counts.unassigned} note="Nobody on it" />
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-white p-3">
        <Select label="Show" value={status} onChange={setStatus} options={[["OPEN", "Open"], ["NEW", "New"], ["IN_PROGRESS", "In progress"], ["WAITING_CLIENT", "Waiting on client"], ["RESOLVED", "Resolved"], ["CLOSED", "Closed"], ["ALL", "All"]]} />
        <Select label="Kind" value={kind} onChange={setKind} options={[["", "Any kind"], ...kinds.map((k) => [k, ticketKindLabels[k]] as [string, string])]} />
        <Select label="Assigned" value={who} onChange={setWho} options={[["", "Anyone"], ["me", "Me"], ["none", "Nobody"]]} />
        <label className="flex-1 text-xs text-slate-600">
          Search
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Client, title or words" className="mt-1 block w-full min-w-40 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
      </div>

      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="space-y-2">
          {rows === null ? (
            <p className="text-sm text-slate-500">Loading requests...</p>
          ) : rows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-6 text-center text-sm text-slate-500">
              No requests here. Clients send them from the Support page of their portal.
            </p>
          ) : (
            rows.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setOpenId(r.id)}
                className={`block w-full rounded-xl border bg-white p-3 text-left shadow-sm hover:border-slate-400 ${openId === r.id ? "border-slate-900 ring-1 ring-slate-900" : "border-slate-200"}`}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-500">#{r.number}</span>
                  <Badge tone={priorityTone[r.priority] ?? ""}>{label(ticketPriorityLabels, r.priority)}</Badge>
                  <Badge tone="bg-slate-100 text-slate-700">{label(ticketKindLabels, r.kind)}</Badge>
                  <Badge tone={statusTone[r.status] ?? ""}>{teamStatus(r.status)}</Badge>
                  {r.channel === "VOICE" ? <Badge tone="bg-fuchsia-50 text-fuchsia-700">Voice</Badge> : null}
                </div>
                <p className="mt-1 text-sm font-medium text-slate-900">{r.title}</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {r.companyName}
                  {r.projectName ? ` · ${r.projectName}` : ""} · {when(r.createdAt)} · {r.assigneeName ? r.assigneeName : "Unassigned"}
                </p>
              </button>
            ))
          )}
        </div>

        <div>
          {openId ? (
            <TicketDetail key={openId} id={openId} staff={staff} onChanged={() => void load()} />
          ) : (
            <p className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center text-sm text-slate-500">Pick a request to see it.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function Tile({ label: name, value, note, warn }: { label: string; value: number; note: string; warn?: boolean }) {
  return (
    <div className={`rounded-xl border bg-white p-3 ${warn ? "border-red-300" : "border-slate-200"}`}>
      <p className="text-xs uppercase tracking-wide text-slate-500">{name}</p>
      <p className={`text-2xl font-semibold ${warn ? "text-red-700" : "text-slate-900"}`}>{value}</p>
      <p className="text-xs text-slate-500">{note}</p>
    </div>
  );
}

function Select({ label: name, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="text-xs text-slate-600">
      {name}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="mt-1 block rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm">
        {options.map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </select>
    </label>
  );
}

function TicketDetail({ id, staff, onChanged }: { id: string; staff: { id: string; name: string }[]; onChanged: () => void }) {
  const [t, setT] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [transcript, setTranscript] = useState("");
  const [reply, setReply] = useState("");
  const [internal, setInternal] = useState(false);
  const [resolution, setResolution] = useState("");
  const [notify, setNotify] = useState(true);

  const load = useCallback(async () => {
    try {
      const d = await api<Detail>(`/api/tickets/${id}`);
      setT(d);
      setTitle(d.title);
      setSummary(d.summary);
      setTranscript(d.message);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load this request");
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function act(run: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await run();
      if (done) setNotice(done);
      await load();
      onChanged();
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work");
      return null;
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>, done?: string) => act(() => api(`/api/tickets/${id}`, { method: "PATCH", ...jsonBody(body) }), done);

  if (!t) return <p className="text-sm text-slate-500">{error || "Loading..."}</p>;
  const open = t.status === "NEW" || t.status === "IN_PROGRESS" || t.status === "WAITING_CLIENT";
  const inputCls = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm";

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs text-slate-500">
            #{t.number} · <Link href={`/crm/${t.companyId}`} className="hover:underline">{t.companyName}</Link> · from {t.createdByName ?? "client"} · {when(t.createdAt)}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {label(ticketLanguageLabels, t.language)} · {t.channel === "VOICE" ? `voice note${t.audioSeconds ? ` (${t.audioSeconds}s)` : ""}` : "typed"} ·{" "}
            {t.triage === "AI" ? `read by AI${t.triageModel ? ` (${t.triageModel})` : ""}` : t.triage === "PENDING" ? "no transcript yet" : "sorted by keyword rules"}
          </p>
        </div>
        <Badge tone={statusTone[t.status] ?? ""}>{teamStatus(t.status)}</Badge>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-slate-600">
          Kind
          <select value={t.kind} disabled={busy} onChange={(e) => void patch({ kind: e.target.value })} className={inputCls}>
            {kinds.map((k) => (
              <option key={k} value={k}>{ticketKindLabels[k]}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          Priority
          <select value={t.priority} disabled={busy} onChange={(e) => void patch({ priority: e.target.value })} className={inputCls}>
            {priorities.map((p) => (
              <option key={p} value={p}>{ticketPriorityLabels[p]}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          Assigned to
          <select value={t.assigneeId ?? ""} disabled={busy} onChange={(e) => void patch({ assigneeId: e.target.value }, "Assigned")} className={inputCls}>
            <option value="">Nobody</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          Project
          <select value={t.projectId ?? ""} disabled={busy} onChange={(e) => void patch({ projectId: e.target.value })} className={inputCls}>
            <option value="">No project</option>
            {t.projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        {t.status !== "RESOLVED" ? (
          <label className="text-xs text-slate-600">
            Status
            <select value={t.status} disabled={busy} onChange={(e) => void patch({ status: e.target.value })} className={inputCls}>
              <option value="NEW">New</option>
              <option value="IN_PROGRESS">In progress</option>
              <option value="WAITING_CLIENT">Waiting on client</option>
              <option value="CLOSED">Closed (no action)</option>
            </select>
          </label>
        ) : (
          <div className="text-xs text-slate-600">
            Status
            <button type="button" disabled={busy} onClick={() => void patch({ status: "IN_PROGRESS" }, "Reopened")} className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
              Reopen
            </button>
          </div>
        )}
        <div className="text-xs text-slate-600">
          Task board
          {t.taskId && t.projectId ? (
            <Link href={`/projects/${t.projectId}`} className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-sky-700 hover:underline">
              Open the task on the project board
            </Link>
          ) : (
            <button
              type="button"
              disabled={busy || !t.projectId}
              title={t.projectId ? "" : "Pick the project first"}
              onClick={() => void act(() => api(`/api/tickets/${id}/task`, { method: "POST" }), "Added to the task board")}
              className="mt-1 block rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Add to task board
            </button>
          )}
        </div>
      </div>

      <section className="space-y-2">
        <label className="block text-xs text-slate-600">
          Title
          <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
        </label>
        <label className="block text-xs text-slate-600">
          Summary for the developer (English)
          <textarea rows={4} value={summary} maxLength={5000} onChange={(e) => setSummary(e.target.value)} className={inputCls} />
        </label>
        {title !== t.title || summary !== t.summary ? (
          <button type="button" disabled={busy || !title.trim()} onClick={() => void patch({ title, summary }, "Saved")} className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-40">
            Save title and summary
          </button>
        ) : null}
      </section>

      <section className="space-y-2 rounded-lg bg-slate-50 p-3">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">What the client sent</p>
        {t.hasAudio ? <audio controls preload="none" src={`/api/tickets/${id}/audio`} className="w-full" /> : null}
        {t.channel === "VOICE" ? (
          <>
            <label className="block text-xs text-slate-600">
              Transcript {t.message ? "(from the client's browser; correct it if needed)" : "(none yet: listen and type what the client said)"}
              <textarea rows={3} value={transcript} maxLength={5000} onChange={(e) => setTranscript(e.target.value)} className={inputCls} />
            </label>
            <button
              type="button"
              disabled={busy || !transcript.trim()}
              onClick={() =>
                void act(async () => {
                  if (transcript !== t.message) await api(`/api/tickets/${id}`, { method: "PATCH", ...jsonBody({ message: transcript }) });
                  return api(`/api/tickets/${id}/analyse`, { method: "POST" });
                }, "Analysed again")
              }
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Save transcript and analyse
            </button>
          </>
        ) : (
          <>
            <p className="whitespace-pre-wrap text-sm text-slate-800">{t.message}</p>
            <button type="button" disabled={busy} onClick={() => void act(() => api(`/api/tickets/${id}/analyse`, { method: "POST" }), "Analysed again")} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs">
              Analyse again
            </button>
          </>
        )}
      </section>

      <section>
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Thread</p>
        <ul className="mt-2 space-y-2">
          {t.updates.map((u) =>
            u.body ? (
              <li key={u.id} className={`rounded-lg px-3 py-2 text-sm ${u.internal ? "border border-dashed border-amber-300 bg-amber-50" : u.authorRole === "CLIENT" ? "bg-sky-50" : "bg-slate-50"}`}>
                <p className="text-xs text-slate-500">
                  {u.authorRole === "CLIENT" ? `${u.authorName} (client)` : u.authorName || "Team"} · {when(u.createdAt)}
                  {u.internal ? " · internal, client cannot see" : ""}
                  {u.statusTo ? ` · ${teamStatus(u.statusTo)}` : ""}
                </p>
                <p className="whitespace-pre-wrap text-slate-800">{u.body}</p>
              </li>
            ) : u.statusTo ? (
              <li key={u.id} className="text-xs text-slate-500">
                {when(u.createdAt)} · {u.statusFrom ? `${teamStatus(u.statusFrom)} to ` : ""}
                {teamStatus(u.statusTo)}
                {u.authorName ? ` by ${u.authorName}` : ""}
              </li>
            ) : null
          )}
        </ul>
        {t.status !== "CLOSED" ? (
          <div className="mt-2 space-y-1">
            <textarea rows={2} value={reply} maxLength={5000} onChange={(e) => setReply(e.target.value)} placeholder={internal ? "Note for the team only" : "Reply to the client"} className={inputCls} />
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-slate-600">
                <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note
              </label>
              <button
                type="button"
                disabled={busy || !reply.trim()}
                onClick={() =>
                  void act(async () => {
                    await api(`/api/tickets/${id}/updates`, { method: "POST", ...jsonBody({ body: reply.trim(), internal }) });
                    setReply("");
                  }, internal ? "Note added" : "Reply sent to the client's portal")
                }
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40"
              >
                {internal ? "Add note" : "Send reply"}
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {open ? (
        <section className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
          <p className="text-xs font-medium uppercase tracking-wide text-emerald-800">Resolve</p>
          <textarea
            rows={3}
            value={resolution}
            maxLength={5000}
            onChange={(e) => setResolution(e.target.value)}
            placeholder="What was done, in words the client understands. They will read this."
            className={inputCls}
          />
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-700">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Email the client{t.createdByEmail ? "" : " (no email on file)"}
            </label>
            <button
              type="button"
              disabled={busy || resolution.trim().length < 3}
              onClick={() =>
                void act(async () => {
                  const r = await api<{ clientEmailed: boolean; mailNote: string | null }>(`/api/tickets/${id}/resolve`, { method: "POST", ...jsonBody({ resolution: resolution.trim(), notify }) });
                  setResolution("");
                  setNotice(r.clientEmailed ? "Resolved. The client was emailed and sees it in their portal." : `Resolved. The client sees it in their portal.${r.mailNote ? ` Email: ${r.mailNote}` : ""}`);
                })
              }
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
            >
              Mark resolved
            </button>
          </div>
        </section>
      ) : t.resolution ? (
        <section className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm">
          <p className="text-xs font-medium text-emerald-800">Resolved{t.resolvedAt ? ` ${when(t.resolvedAt)}` : ""}</p>
          <p className="whitespace-pre-wrap text-emerald-950">{t.resolution}</p>
        </section>
      ) : null}

      {notice ? <p className="text-sm text-emerald-700" role="status">{notice}</p> : null}
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
