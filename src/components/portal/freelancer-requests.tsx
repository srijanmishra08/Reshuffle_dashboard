"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, jsonBody } from "@/lib/api";
import { isOpenRequest, requestKindLabels, requestStatusLabels, type RequestKind, type RequestStatus } from "@/lib/schemas/client-requests";

type Item = {
  id: string;
  ref: string;
  companyName: string;
  projectName: string | null;
  kind: string;
  priority: string;
  title: string;
  summary: string;
  message: string;
  transcript: string | null;
  hasAudio: boolean;
  status: string;
  resolution: string | null;
  events: { id: string; kind: string; body: string; author: string; createdAt: string | Date }[];
};

const priorityTone: Record<string, string> = {
  URGENT: "bg-rose-600 text-white",
  HIGH: "bg-rose-100 text-rose-800",
  MEDIUM: "bg-amber-100 text-amber-800",
  LOW: "bg-stone-100 text-stone-700",
};

function RequestItem({ r, readOnly }: { r: Item; readOnly: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = isOpenRequest(r.status);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/portal/freelancer/requests/${r.id}`, { method: "POST", ...jsonBody(body) });
      setText("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work");
    } finally {
      setBusy(false);
    }
  }

  const comments = r.events.filter((e) => e.kind === "COMMENT" || e.kind === "REOPENED");

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-stone-900">
            <span className="mr-2 font-mono text-xs text-stone-500">{r.ref}</span>
            {r.title}
          </p>
          <p className="text-xs text-stone-500">
            {r.companyName}
            {r.projectName ? ` · ${r.projectName}` : ""} · {requestKindLabels[r.kind as RequestKind] ?? r.kind}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-xs ${priorityTone[r.priority] ?? priorityTone.LOW}`}>{r.priority.toLowerCase()}</span>
          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">{requestStatusLabels[r.status as RequestStatus] ?? r.status}</span>
        </div>
      </div>
      {r.summary ? <p className="mt-1 text-sm text-stone-700">{r.summary}</p> : null}
      <details className="mt-1">
        <summary className="cursor-pointer text-xs text-stone-500">
          The client&apos;s own words{comments.length ? ` and ${comments.length} message${comments.length === 1 ? "" : "s"}` : ""}
        </summary>
        {r.message ? <p className="mt-1 whitespace-pre-line text-sm text-stone-600">{r.message}</p> : null}
        {r.hasAudio ? <audio controls preload="none" src={`/api/portal/freelancer/requests/${r.id}/audio`} className="mt-1 h-10 max-w-full" /> : null}
        {r.transcript ? <p className="mt-1 text-xs text-stone-500">Transcript: {r.transcript}</p> : null}
        <ul className="mt-2 space-y-1">
          {comments.map((e) => (
            <li key={e.id} className="text-sm text-stone-700">
              <span className="text-xs font-medium text-stone-500">{e.author}: </span>
              {e.body}
            </li>
          ))}
        </ul>
      </details>
      {r.resolution && !open ? <p className="mt-1 text-xs text-emerald-800">Resolved: {r.resolution}</p> : null}

      {open && !readOnly ? (
        <div className="mt-2 space-y-2">
          <textarea
            rows={2}
            value={text}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
            placeholder="What you did (to resolve), or a message to the client"
            aria-label="Resolution or message"
            className="block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
          />
          <div className="flex flex-wrap items-center gap-2">
            {r.status !== "IN_PROGRESS" ? (
              <button disabled={busy} onClick={() => void act({ action: "start" })} className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                Start work
              </button>
            ) : null}
            <button
              disabled={busy || !text.trim()}
              onClick={() => void act({ action: "resolve", resolution: text.trim() })}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              Resolve
            </button>
            <button
              disabled={busy || !text.trim()}
              onClick={() => void act({ action: "message", body: text.trim() })}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 disabled:opacity-50"
            >
              Message the client
            </button>
            {error ? (
              <span className="text-xs text-rose-600" role="alert">
                {error}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Client requests the team assigned to this freelancer: start, resolve with a note the client sees, or reply. */
export function FreelancerRequests({ requests, readOnly = false }: { requests: Item[]; readOnly?: boolean }) {
  return (
    <ul className="divide-y divide-stone-100">
      {requests.map((r) => (
        <RequestItem key={r.id} r={r} readOnly={readOnly} />
      ))}
    </ul>
  );
}
