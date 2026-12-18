import Link from "next/link";
import { PortalShell } from "@/components/portal/portal-shell";
import { RequestComposer } from "@/components/portal/request-composer";
import { RequestThreadActions } from "@/components/portal/request-thread-actions";
import { Card, Empty, Pill, day } from "@/components/portal/ui";
import { isRequestStatus, requestKindLabels, requestStatusLabels, type RequestKind } from "@/lib/schemas/client-requests";
import { getDb } from "@/server/db/client";
import { requirePortalUser } from "@/server/portal-guard";
import { listClientRequests } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const metadata = { title: "Requests", robots: { index: false, follow: false } };

const statusTone = (s: string) => (s === "RESOLVED" ? "good" : s === "CLOSED" ? "muted" : s === "DECLINED" ? "warn" : s === "IN_PROGRESS" ? "info" : "wait");
const statusLabel = (s: string | null) => (s && isRequestStatus(s) ? requestStatusLabels[s] : (s ?? ""));
const time = (d: Date) => d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

function eventLine(e: { kind: string; status: string | null; body: string }): string {
  switch (e.kind) {
    case "CREATED":
      return e.body ? `Sent: ${e.body}` : "Sent a voice note";
    case "STATUS":
      return `${statusLabel(e.status)}${e.body ? `: ${e.body}` : ""}`;
    case "RESOLVED":
      return `Resolved: ${e.body}`;
    case "DECLINED":
      return `Declined: ${e.body}`;
    case "REOPENED":
      return `Still a problem: ${e.body}`;
    case "CLOSED":
      return `Confirmed fixed${e.body && e.body !== "Confirmed fixed." ? `: ${e.body}` : ""}`;
    default:
      return e.body;
  }
}

export default async function ClientRequestsPage() {
  const user = await requirePortalUser("CLIENT");
  const result = await listClientRequests(getDb(), user);
  const shell = { area: "Client portal", userName: user.name, previewing: user.previewing, readOnlyPreview: user.previewReadOnly };

  if (!result.ok) {
    return (
      <PortalShell {...shell} title="Requests">
        <Card title="Your account is not set up yet">
          <Empty>{result.error}</Empty>
        </Card>
      </PortalShell>
    );
  }

  const { requests, projects } = result.data;
  const open = requests.filter((r) => r.status !== "CLOSED" && r.status !== "DECLINED");
  const done = requests.filter((r) => r.status === "CLOSED" || r.status === "DECLINED");

  const item = (r: (typeof requests)[number]) => (
    <li key={r.id} className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-stone-900">
            <span className="mr-2 font-mono text-xs text-stone-500">{r.ref}</span>
            {r.title || "Your request"}
          </p>
          <p className="text-xs text-stone-500">
            {requestKindLabels[r.kind as RequestKind] ?? r.kind} · sent {day(r.createdAt)}
            {r.projectName ? ` · ${r.projectName}` : ""}
            {r.channel === "VOICE" ? " · voice note" : ""}
          </p>
        </div>
        <Pill tone={statusTone(r.status)}>{statusLabel(r.status)}</Pill>
      </div>

      {r.summary ? (
        <p className="mt-2 rounded-lg bg-stone-50 px-3 py-2 text-sm text-stone-700">
          <span className="text-xs font-medium uppercase tracking-wide text-stone-500">What we understood: </span>
          {r.summary}
        </p>
      ) : null}
      {r.hasAudio ? <audio controls preload="none" src={`/api/portal/client/requests/${r.id}/audio`} className="mt-2 h-10 max-w-full" /> : null}
      {r.transcript ? <p className="mt-1 text-xs text-stone-500">Transcript: {r.transcript}</p> : null}
      {r.status === "RESOLVED" && r.resolution ? (
        <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          <span className="font-medium">What we did: </span>
          {r.resolution}
        </p>
      ) : null}

      <details className="mt-2" open={r.status === "RESOLVED"}>
        <summary className="cursor-pointer text-xs text-stone-500">Updates ({r.events.length})</summary>
        <ol className="mt-2 space-y-1.5 border-l border-stone-200 pl-3">
          {r.events.map((e) => (
            <li key={e.id} className="text-sm">
              <span className={`text-xs font-medium ${e.fromClient ? "text-stone-600" : "text-sky-800"}`}>{e.fromClient ? "You" : e.author}</span>
              <span className="ml-2 text-xs text-stone-400">{time(e.createdAt)}</span>
              <p className="whitespace-pre-line text-stone-700">{eventLine(e)}</p>
            </li>
          ))}
        </ol>
      </details>

      <RequestThreadActions id={r.id} status={r.status} readOnly={user.previewReadOnly} />
    </li>
  );

  return (
    <PortalShell {...shell} title="Tell us what you need" subtitle="Report a problem, ask for a change or something new. We reply here, and by email.">
      <p className="text-sm">
        <Link href="/portal" className="text-sky-700 hover:underline">
          ← Back to your projects
        </Link>
      </p>

      <RequestComposer projects={projects} readOnly={user.previewReadOnly} />

      <Card title="Your requests" note={open.length ? `${open.length} open` : undefined}>
        {open.length === 0 ? (
          <Empty>Nothing open. Anything you send appears here with every update from the team.</Empty>
        ) : (
          <ul className="divide-y divide-stone-100">{open.map(item)}</ul>
        )}
      </Card>

      {done.length > 0 ? (
        <Card title="Closed">
          <ul className="divide-y divide-stone-100">{done.map(item)}</ul>
        </Card>
      ) : null}
    </PortalShell>
  );
}
