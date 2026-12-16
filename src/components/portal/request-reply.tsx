"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, jsonBody } from "@/lib/api";

/** The client writes back on a request. On a resolved one this tells the team it is not fixed yet, and reopens it. */
export function RequestReply({ requestId, reopens, readOnly = false }: { requestId: string; reopens: boolean; readOnly?: boolean }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    if (!body.trim()) {
      setError("Write something first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(`/api/portal/client/requests/${requestId}/reply`, { method: "POST", ...jsonBody({ body: body.trim() }) });
      setBody("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your reply");
    } finally {
      setBusy(false);
    }
  }

  if (readOnly) return <p className="text-xs text-stone-500">Preview: replying is off.</p>;

  return (
    <div className="space-y-2">
      <textarea
        rows={2}
        value={body}
        maxLength={5000}
        onChange={(e) => setBody(e.target.value)}
        placeholder={reopens ? "Still not right? Tell the team what is wrong and it goes back to them." : "Add more detail or ask the team something"}
        className="block w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900"
      />
      <div className="flex items-center gap-3">
        <button disabled={busy} onClick={() => void send()} className="rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? "Sending…" : reopens ? "Send and reopen" : "Send"}
        </button>
        {error ? <span className="text-sm text-rose-600" role="alert">{error}</span> : null}
      </div>
    </div>
  );
}
