"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, jsonBody } from "@/lib/api";
import { formatINR, toPaise } from "@/server/lib/money";

type Entry = {
  id: string;
  kind: "INCOME" | "EXPENSE";
  entryDate: string;
  amountPaise: number;
  description: string;
  sourceType: string;
};
type Money = {
  ticketIncomePaise: number;
  otherIncomePaise: number;
  costsPaise: number;
  netPaise: number;
  entries: Entry[];
};

const todayIst = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/**
 * The event's money from the ledger: ticket income booked when a signup is marked paid, costs and other income typed in
 * here. Admins and managers only; for anyone else the money route answers 403 and this panel stays hidden.
 * `version` changes whenever the event reloads, so marking a signup paid refreshes the figures.
 */
export function EventMoney({ eventId, version }: { eventId: string; version: number }) {
  const [money, setMoney] = useState<Money | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<"EXPENSE" | "INCOME">("EXPENSE");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIst);
  const [description, setDescription] = useState("");
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    const response = await fetch(`/api/events/${eventId}/money`, { cache: "no-store" }).catch(() => null);
    if (mine !== request.current) return;
    if (response && (response.status === 401 || response.status === 403)) {
      setHidden(true);
      return;
    }
    const json = (await response?.json().catch(() => null)) as { data?: Money; error?: string } | null;
    if (mine !== request.current) return;
    if (!response?.ok || !json?.data) {
      setError(json?.error ?? "Could not load the event's money");
      return;
    }
    setMoney(json.data);
  }, [eventId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load, version]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    let amountPaise: number;
    try {
      amountPaise = Number(toPaise(amount));
    } catch {
      setError("Enter the amount as rupees, for example 2500.00");
      return;
    }
    try {
      const next = await api<Money>(`/api/events/${eventId}/money`, {
        method: "POST",
        ...jsonBody({ kind, amountPaise, entryDate: date, description }),
      });
      request.current++;
      setMoney(next);
      setAmount("");
      setDescription("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add");
    }
  }

  async function removeEntry(id: string) {
    if (!window.confirm("Remove this entry from the ledger?")) return;
    setError("");
    try {
      await api(`/api/ledger/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove");
    }
  }

  if (hidden) return null;

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Money (in the ledger)</h3>
      {error ? <p className="text-sm text-rose-600">{error}</p> : null}
      {money ? (
        <>
          <dl className="grid gap-3 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-slate-500">Ticket income</dt><dd className="font-medium">{formatINR(money.ticketIncomePaise)}</dd></div>
            <div><dt className="text-xs text-slate-500">Other income</dt><dd className="font-medium">{formatINR(money.otherIncomePaise)}</dd></div>
            <div><dt className="text-xs text-slate-500">Costs</dt><dd className="font-medium">{formatINR(money.costsPaise)}</dd></div>
            <div><dt className="text-xs text-slate-500">Net</dt><dd className={`font-medium ${money.netPaise < 0 ? "text-rose-700" : ""}`}>{formatINR(money.netPaise)}</dd></div>
          </dl>
          <ul className="max-h-48 space-y-1 overflow-auto text-sm">
            {money.entries
              .filter((x) => x.sourceType !== "EVENT_TICKET")
              .map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    {x.entryDate} · {x.kind === "EXPENSE" ? "Cost" : "Income"}
                    {x.description ? ` · ${x.description}` : ""}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className={x.kind === "EXPENSE" ? "text-rose-700" : "text-emerald-700"}>
                      {x.kind === "EXPENSE" ? "−" : "+"}{formatINR(x.amountPaise)}
                    </span>
                    <button onClick={() => void removeEntry(x.id)} className="text-xs text-rose-700 underline">Remove</button>
                  </span>
                </li>
              ))}
          </ul>
          <p className="text-xs text-slate-500">Ticket income is booked by itself when a signup is ticked Paid, at that day&apos;s ticket price.</p>
        </>
      ) : (
        <p className="text-sm text-slate-500">Loading…</p>
      )}
      <form onSubmit={(e) => void add(e)} className="flex flex-wrap items-end gap-2 text-sm">
        <select value={kind} onChange={(e) => setKind(e.target.value as "EXPENSE" | "INCOME")} className="rounded-xl border border-slate-200 px-3 py-2">
          <option value="EXPENSE">Cost</option>
          <option value="INCOME">Other income</option>
        </select>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="Amount (₹)" required className="w-28 rounded-xl border border-slate-200 px-3 py-2" />
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required className="rounded-xl border border-slate-200 px-3 py-2" />
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What for (venue, sponsor…)" maxLength={300} className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2" />
        <button className="rounded-xl bg-slate-900 px-3 py-2 text-white">Add</button>
      </form>
    </div>
  );
}
