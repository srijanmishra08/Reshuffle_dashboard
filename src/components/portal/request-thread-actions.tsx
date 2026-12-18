"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, jsonBody } from "@/lib/api";

/**
 * Under each of the client's requests. A resolved request asks "Is it fixed?": yes closes it, no reopens it with what
 * is still wrong. Any request that is not closed takes a follow-up message.
 */
export function RequestThreadActions({ id, status, readOnly = false }: { id: string; status: string; readOnly?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (readOnly || status === "CLOSED") return null;

  async function post(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/portal/client/requests/${id}/${path}`, { method: "POST", ...jsonBody(body) });
      setText("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  const resolved = status === "RESOLVED";

  return (
    <div className="mt-3 space-y-2 border-t border-stone-100 pt-3">
      {resolved ? <p className="text-sm font-medium text-stone-900">Is it fixed?</p> : null}
      <textarea
        rows={2}
        value={text}
        maxLength={2000}
        onChange={(e) => setText(e.target.value)}
        aria-label={resolved ? "What is still wrong" : "Add a message"}
        placeholder={resolved ? "If something is still wrong, tell us what" : "Add more details or ask a question"}
        className="block w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-sm text-stone-900"
      />
      <div className="flex flex-wrap items-center gap-2">
        {resolved ? (
          <>
            <button
              disabled={busy}
              onClick={() => void post("feedback", { fixed: true, body: text.trim() })}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              Yes, it is fixed
            </button>
            <button
              disabled={busy}
              onClick={() => (text.trim() ? void post("feedback", { fixed: false, body: text.trim() }) : setError("Tell us what is still wrong first."))}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 disabled:opacity-50"
            >
              Still a problem
            </button>
          </>
        ) : (
          <button
            disabled={busy || !text.trim()}
            onClick={() => void post("message", { body: text.trim() })}
            className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            Send message
          </button>
        )}
        {error ? (
          <span className="text-xs text-rose-600" role="alert">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}
