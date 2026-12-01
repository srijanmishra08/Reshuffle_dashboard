"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useViewer } from "@/components/viewer";
import { api, jsonBody } from "@/lib/api";
import { followUpEmail, followUpWhatsApp } from "@/lib/follow-up-message";
import { followUpTypeValues } from "@/lib/schemas/follow-ups";
import { useStaff } from "@/lib/use-staff";
import { whatsappLink } from "@/lib/whatsapp";

type Contact = { id: string; name: string; email: string | null; phone: string | null; whatsapp: string | null };
type Lead = {
  id: string;
  title: string;
  stageLabel: string;
  nextFollowUp: string | null;
  companyId: string;
  companyName: string;
  ownerName: string | null;
  contacts: Contact[];
  scheduledEmail: { date: string; to: string } | null;
};
type Action = { id: string; companyId: string; companyName: string; nextAction: string | null; nextActionAt: string; href: string };
type Desk = { today: string; leads: Lead[]; actions: Action[] };

const input = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900";
const label = "block text-xs text-slate-500";
const button = "rounded-lg border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";

/** `YYYY-MM-DD` plus a number of days, in plain calendar arithmetic. */
function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function groupLeads({ today, leads }: Desk) {
  const week = addDays(today, 7);
  const groups: { title: string; tone: string; leads: Lead[] }[] = [
    { title: "Overdue", tone: "text-red-700", leads: leads.filter((l) => l.nextFollowUp && l.nextFollowUp < today) },
    { title: "Today", tone: "text-amber-700", leads: leads.filter((l) => l.nextFollowUp === today) },
    { title: "Next 7 days", tone: "text-slate-900", leads: leads.filter((l) => l.nextFollowUp && l.nextFollowUp > today && l.nextFollowUp <= week) },
    { title: "Later", tone: "text-slate-900", leads: leads.filter((l) => l.nextFollowUp && l.nextFollowUp > week) },
    { title: "No date set", tone: "text-slate-500", leads: leads.filter((l) => !l.nextFollowUp) },
  ];
  return groups.filter((g) => g.leads.length > 0);
}

export function FollowUpDesk() {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [gmail, setGmail] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState("");
  const { staff, currentUserId } = useStaff();
  const sender = staff.find((m) => m.id === currentUserId)?.name ?? null;

  const load = useCallback(async () => {
    try {
      setDesk(await api<Desk>("/api/follow-ups"));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load follow-ups");
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
      api<{ connected: boolean }>("/api/mail/status").then((s) => setGmail(s.connected)).catch(() => setGmail(null));
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function act(action: () => Promise<unknown>, failure: string) {
    setError("");
    setNotice("");
    try {
      await action();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : failure);
    }
  }

  if (!desk) return <p className="text-sm text-slate-500">{error || "Loading follow-ups..."}</p>;

  const groups = groupLeads(desk);

  return (
    <div className="space-y-5">
      {gmail === false ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Gmail is not connected, so email cannot be sent or scheduled. An admin can connect it in Settings.</p>
      ) : null}
      {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
      {notice ? <p className="text-sm text-emerald-700" role="status">{notice}</p> : null}

      {desk.actions.length > 0 ? (
        <section>
          <h3 className="text-sm font-semibold text-slate-900">Next actions you logged ({desk.actions.length})</h3>
          <ul className="mt-2 space-y-2">
            {desk.actions.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
                <span>
                  <Link href={a.href} className="font-medium text-slate-900 hover:underline">{a.companyName}</Link>
                  <span className="text-slate-600"> · {a.nextAction ?? "Follow up"} · {new Date(a.nextActionAt).toLocaleDateString("en-IN")}</span>
                </span>
                <button
                  type="button"
                  className={button}
                  onClick={() => void act(() => api(`/api/companies/${a.companyId}/interactions/${a.id}`, { method: "PATCH", ...jsonBody({ done: true }) }), "Could not mark it done")}
                >
                  Done
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {groups.length === 0 ? (
        <p className="text-sm text-slate-500">
          No open leads. Record one on <Link href="/sales" className="underline">Record sales</Link>.
        </p>
      ) : null}

      {groups.map((group) => (
        <section key={group.title}>
          <h3 className={`text-sm font-semibold ${group.tone}`}>{group.title} ({group.leads.length})</h3>
          <ul className="mt-2 space-y-2">
            {group.leads.map((lead) => (
              <LeadRow
                key={lead.id}
                lead={lead}
                today={desk.today}
                sender={sender}
                gmail={gmail}
                open={open === lead.id}
                onToggle={() => setOpen(open === lead.id ? "" : lead.id)}
                onDate={(nextFollowUp) => void act(() => api(`/api/deals/${lead.id}`, { method: "PATCH", ...jsonBody({ nextFollowUp }) }), "Could not save the date")}
                onSaved={(message) => {
                  setOpen("");
                  void load().then(() => setNotice(message));
                }}
                onOpenedWhatsApp={(contact) =>
                  void act(
                    () =>
                      api(`/api/companies/${lead.companyId}/interactions`, {
                        method: "POST",
                        ...jsonBody({ type: "WHATSAPP", dealId: lead.id, contactId: contact.id, summary: `Opened a WhatsApp message to ${contact.name}` }),
                      }),
                    "WhatsApp opened, but it could not be logged"
                  )
                }
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

type RowProps = {
  lead: Lead;
  today: string;
  sender: string | null;
  gmail: boolean | null;
  open: boolean;
  onToggle: () => void;
  onDate: (date: string | null) => void;
  onSaved: (message: string) => void;
  onOpenedWhatsApp: (contact: Contact) => void;
};

function LeadRow({ lead, today, sender, gmail, open, onToggle, onDate, onSaved, onOpenedWhatsApp }: RowProps) {
  const { salesOnly } = useViewer();
  const [picked, setPicked] = useState("");
  const contact = lead.contacts.find((c) => c.id === picked) ?? lead.contacts.find((c) => c.email || c.phone || c.whatsapp) ?? lead.contacts[0];
  const wa = contact ? whatsappLink(contact.whatsapp || contact.phone, followUpWhatsApp({ contactName: contact.name, title: lead.title, sender })) : null;

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/sales/${lead.id}`} className="font-medium text-slate-900 hover:underline">{lead.companyName}</Link>
          <p className="text-xs text-slate-600">
            {lead.title !== lead.companyName ? `${lead.title} · ` : ""}{lead.stageLabel}
            {!salesOnly && lead.ownerName ? ` · ${lead.ownerName}` : ""}
          </p>
          {lead.contacts.length > 1 ? (
            <select aria-label={`Contact at ${lead.companyName}`} value={contact?.id ?? ""} onChange={(e) => setPicked(e.target.value)} className="mt-1 rounded border border-slate-300 px-1 py-0.5 text-xs text-slate-700">
              {lead.contacts.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          ) : null}
          <p className="mt-1 text-xs text-slate-500">
            {contact ? [contact.name, contact.email, contact.phone].filter(Boolean).join(" · ") : "No contact saved"}
          </p>
          {lead.scheduledEmail ? (
            <p className="mt-1 text-xs text-sky-700">Email to {lead.scheduledEmail.to} goes out on {lead.scheduledEmail.date} at about 8:30 am</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-slate-500">
            Next follow-up
            <input type="date" min={today} value={lead.nextFollowUp ?? ""} onChange={(e) => onDate(e.target.value || null)} className="mt-1 block rounded border border-slate-300 px-1 py-1 text-xs text-slate-900" />
          </label>
          {lead.nextFollowUp ? (
            <button type="button" className={button} onClick={() => onDate(null)}>Done</button>
          ) : null}
          {wa && contact ? (
            <a href={wa} target="_blank" rel="noopener noreferrer" className={button} onClick={() => onOpenedWhatsApp(contact)}>WhatsApp</a>
          ) : (
            <span className="px-1 py-1 text-xs text-slate-400">No phone for WhatsApp</span>
          )}
          <button type="button" onClick={onToggle} aria-expanded={open} className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white">
            {open ? "Close" : "Record follow-up"}
          </button>
        </div>
      </div>
      {open ? <RecordForm lead={lead} contact={contact} today={today} sender={sender} gmail={gmail} onSaved={onSaved} /> : null}
    </li>
  );
}

type FormProps = { lead: Lead; contact: Contact | undefined; today: string; sender: string | null; gmail: boolean | null; onSaved: (message: string) => void };

const typeLabels: Record<(typeof followUpTypeValues)[number], string> = { CALL: "Call", MEETING: "Meeting", EMAIL: "Email", WHATSAPP: "WhatsApp" };

function RecordForm({ lead, contact, today, sender, gmail, onSaved }: FormProps) {
  const draft = followUpEmail({ contactName: contact?.name, title: lead.title, sender });
  const [type, setType] = useState<(typeof followUpTypeValues)[number]>("CALL");
  const [note, setNote] = useState("");
  const [nextDate, setNextDate] = useState(lead.nextFollowUp && lead.nextFollowUp > today ? lead.nextFollowUp : "");
  const [when, setWhen] = useState<"" | "NOW" | "ON_DATE">("");
  const [to, setTo] = useState(contact?.email ?? "");
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One key per open form, so a double click or a retry never emails twice.
  const key = useRef(crypto.randomUUID());
  const canSchedule = nextDate > today;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (when === "ON_DATE" && !canSchedule) {
      setError("To send on the date, pick a next follow-up date after today");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api<{ mail: { status: string; lastError: string | null } | null }>("/api/follow-ups", {
        method: "POST",
        ...jsonBody({
          dealId: lead.id,
          contactId: contact?.id,
          type,
          note,
          // An empty box keeps whatever date the lead already has.
          nextDate: nextDate || undefined,
          email: when ? { when, to, subject, body } : undefined,
          idempotencyKey: key.current,
        }),
      });
      const mail = result.mail;
      onSaved(
        !mail
          ? "Follow-up recorded."
          : mail.status === "SENT"
            ? `Follow-up recorded and emailed to ${to}.`
            : when === "ON_DATE"
              ? `Follow-up recorded. The email goes to ${to} on ${nextDate}.`
              : `Follow-up recorded. The email is not sent yet (${mail.lastError ?? "it will be retried"}).`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record the follow-up");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className={label}>
          How
          <select value={type} onChange={(e) => setType(e.target.value as typeof type)} className={input}>
            {followUpTypeValues.map((t) => (
              <option key={t} value={t}>{typeLabels[t]}</option>
            ))}
          </select>
        </label>
        <label className={label}>
          Next follow-up date
          <input type="date" min={today} value={nextDate} onChange={(e) => setNextDate(e.target.value)} className={input} />
        </label>
      </div>
      <label className={label}>
        What happened
        <textarea required rows={2} value={note} onChange={(e) => setNote(e.target.value)} className={input} />
      </label>
      <label className={label}>
        Email the client
        <select value={when} onChange={(e) => setWhen(e.target.value as typeof when)} className={input} disabled={gmail === false}>
          <option value="">No email</option>
          <option value="NOW">Send now</option>
          <option value="ON_DATE">Send on the next follow-up date</option>
        </select>
      </label>
      {when ? (
        <>
          <label className={label}>
            To
            <input required type="email" value={to} onChange={(e) => setTo(e.target.value)} className={input} />
          </label>
          <label className={label}>
            Subject
            <input required value={subject} onChange={(e) => setSubject(e.target.value)} className={input} />
          </label>
          <label className={label}>
            Message
            <textarea required rows={6} value={body} onChange={(e) => setBody(e.target.value)} className={input} />
          </label>
          {when === "ON_DATE" ? (
            <p className="text-xs text-slate-500">Goes out at about 8:30 am on that day. It is cancelled if you move the date, mark it done, or the lead is accepted or lost.</p>
          ) : null}
        </>
      ) : null}
      {error ? <p className="text-xs text-rose-600" role="alert">{error}</p> : null}
      <button disabled={busy} className="rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
        {busy ? "Saving..." : "Save follow-up"}
      </button>
    </form>
  );
}
