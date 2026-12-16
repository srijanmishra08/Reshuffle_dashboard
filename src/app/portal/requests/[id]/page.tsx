import Link from "next/link";
import { PortalShell } from "@/components/portal/portal-shell";
import { clock } from "@/components/portal/request-list";
import { RequestReply } from "@/components/portal/request-reply";
import { Card, Empty, Pill, day } from "@/components/portal/ui";
import { getDb } from "@/server/db/client";
import { requirePortalUser } from "@/server/portal-guard";
import { getClientRequest } from "@/server/services/client-requests";

export const dynamic = "force-dynamic";
export const metadata = { title: "Request", robots: { index: false, follow: false } };

const when = (d: Date | string) =>
  new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

export default async function ClientRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePortalUser("CLIENT");
  const { id } = await params;
  const result = await getClientRequest(getDb(), user, id);
  const shell = { area: "Client portal", userName: user.name, previewing: user.previewing, readOnlyPreview: user.previewReadOnly };

  if (!result.ok) {
    return (
      <PortalShell {...shell} title="Request">
        <Card title="Not found">
          <Empty>{result.error}</Empty>
        </Card>
      </PortalShell>
    );
  }

  const r = result.data;
  const done = r.status === "RESOLVED" || r.status === "WONT_DO";
  return (
    <PortalShell {...shell} title={r.title || "Your message"} subtitle={`${r.number} · sent ${day(r.createdAt)}${r.projectName ? ` · ${r.projectName}` : ""}`}>
      <p className="text-sm">
        <Link href="/portal/requests" className="text-sky-700 hover:underline">← All requests</Link>
      </p>

      <Card title="Where it stands">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={done || r.status === "CLOSED" ? "good" : r.status === "IN_PROGRESS" ? "info" : "wait"}>{r.statusLabel}</Pill>
          {r.title ? <Pill>{r.kindLabel}</Pill> : null}
        </div>
        {r.resolutionNote && (done || r.status === "CLOSED") ? <p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{r.resolutionNote}</p> : null}
      </Card>

      <Card title="What you sent">
        {r.text ? <p className="whitespace-pre-wrap text-sm text-stone-800">{r.text}</p> : null}
        {r.hasAudio ? (
          <div className="mt-2 space-y-1">
            <audio controls preload="none" src={`/api/portal/client/requests/${r.id}/audio`} className="w-full max-w-md" aria-label="Your voice note" />
            {r.audioSeconds ? <p className="text-xs text-stone-500">Voice note, {clock(r.audioSeconds)}</p> : null}
            {r.transcript ? <p className="text-sm italic text-stone-600">“{r.transcript}”</p> : null}
          </div>
        ) : null}
        {r.clientAck ? <p className="mt-3 text-sm text-stone-600">{r.clientAck}</p> : null}
      </Card>

      <Card title="Updates">
        {r.updates.length === 0 ? (
          <Empty>No updates yet. You will see every step here, and we email you when it is done.</Empty>
        ) : (
          <ol className="space-y-3">
            {r.updates.map((u) => (
              <li key={u.id} className={`rounded-lg p-3 text-sm ${u.authorRole === "CLIENT" ? "bg-stone-100" : "bg-white ring-1 ring-stone-200"}`}>
                <p className="text-xs text-stone-500">
                  {u.authorRole === "CLIENT" ? "You" : u.authorRole === "SYSTEM" ? "Update" : u.authorName} · {when(u.createdAt)}
                  {u.toStatusLabel ? <span className="ml-2 font-medium text-stone-700">→ {u.toStatusLabel}</span> : null}
                </p>
                {u.body ? <p className="mt-1 whitespace-pre-wrap text-stone-800">{u.body}</p> : null}
              </li>
            ))}
          </ol>
        )}
        {r.status !== "CLOSED" ? (
          <div className="mt-4">
            <RequestReply requestId={r.id} reopens={done} readOnly={user.previewReadOnly} />
          </div>
        ) : (
          <p className="mt-4 text-xs text-stone-500">This request is closed. Send a new message from your requests page if you need anything else.</p>
        )}
      </Card>
    </PortalShell>
  );
}
