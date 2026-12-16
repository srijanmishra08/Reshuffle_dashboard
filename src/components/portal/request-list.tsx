import Link from "next/link";
import { Mic } from "lucide-react";
import { Empty, Pill, day } from "@/components/portal/ui";
import type { ClientRequestView } from "@/server/services/client-requests";

const tone = (status: string) =>
  status === "RESOLVED" || status === "CLOSED" ? "good" : status === "IN_PROGRESS" ? "info" : status === "WONT_DO" ? "muted" : "wait";

export const clock = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");

/** The client's requests, newest first, with where each one stands and the team's last word on it. */
export function RequestList({ requests, empty = "Nothing sent yet." }: { requests: ClientRequestView[]; empty?: string }) {
  if (requests.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="divide-y divide-stone-100">
      {requests.map((r) => (
        <li key={r.id} className="py-3">
          <Link href={`/portal/requests/${r.id}`} className="block rounded-lg hover:bg-stone-50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-stone-500">{r.number}</span>
                {r.title ? <span className="text-sm font-medium text-stone-900">{r.title}</span> : <span className="text-sm text-stone-500">Reading your message…</span>}
                {r.unread ? <span className="rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-semibold uppercase text-white">New update</span> : null}
              </div>
              <div className="flex items-center gap-2 text-xs text-stone-500">
                <span>{day(r.createdAt)}</span>
                <Pill tone={tone(r.status)}>{r.statusLabel}</Pill>
              </div>
            </div>
            <p className="mt-1 line-clamp-2 text-sm text-stone-600">
              {r.hasAudio ? (
                <span className="mr-1 inline-flex items-center gap-1 text-stone-500">
                  <Mic className="h-3.5 w-3.5" aria-hidden /> Voice note {clock(r.audioSeconds)}
                  {r.text ? " ·" : ""}
                </span>
              ) : null}
              {r.text}
            </p>
            {r.resolutionNote && (r.status === "RESOLVED" || r.status === "WONT_DO" || r.status === "CLOSED") ? (
              <p className="mt-1 text-sm text-emerald-800">Team: {r.resolutionNote}</p>
            ) : r.clientAck ? (
              <p className="mt-1 text-sm italic text-stone-500">{r.clientAck}</p>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
