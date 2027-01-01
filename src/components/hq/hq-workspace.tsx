"use client";

import { historyFrom, relevant } from "@/lib/client-history";
import { ClientHistory } from "@/components/client-history";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Briefcase, Code2, ArrowDown, ArrowUpRight, Search, ShieldCheck } from "lucide-react";
import { departmentKeys, departmentLabels, isDepartmentKey, registryKinds, registryVisibility, type DepartmentKey } from "@/lib/hq-types";
import { hqImportSchema } from "@/lib/schemas/hq";

type RecordRow = {
  id: string; externalId: string; source: string; kind: string; title: string; summary: string;
  sourceUrl: string | null; department: string | null; visibility: string; evidence: string; createdAt: string;
};
type ImportReport = { dryRun: boolean; requested: number; newRecords: number; unchanged: number; inserted: number; conflicts: { source: string; externalId: string }[] };
const tabs = ["ALL", ...registryKinds] as const;
const labels: Record<string, string> = { ALL: "All records", DOCUMENT: "Knowledge & documents", PROJECT: "Project portfolio", SOFTWARE: "Software registry" };
const stages = [
  ["01","Lead intake","Sales · CRM · referrals"],
  ["02","Discovery & diagnosis","Requirements · outcome targets"],
  ["03","Solution & scope","Strategy · people · technology"],
  ["04","Approval & allocation","Finance · delivery · staffing"],
  ["05","Delivery","Engineering · creative · marketing"],
  ["06","Quality & review","Acceptance · feedback · revisions"],
  ["07","Launch & handover","Deliverables · access · training"],
  ["08","Measure & reconcile","Reporting · invoice · renewal"],
  ["09","Knowledge & reuse","Case study · playbook · modules"],
];
const filterClass = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";

function Workflow() {
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="flex items-center gap-2">
      <ShieldCheck className="h-5 w-5 text-teal-700" />
      <h2 className="font-semibold">Company operating flow</h2>
    </div>
    <p className="mt-1 text-sm text-slate-500">Every handoff feeds the shared registry. Data remains restricted to authorized users.</p>
    <ol className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-3">
      {stages.map(([n, title, detail], i) => <li key={n} className="relative rounded-xl border border-slate-200 bg-slate-50 p-3">
        <span className="text-xs font-semibold text-teal-700">STEP {n}</span>
        <p className="mt-1 text-sm font-semibold">{title}</p>
        <p className="text-xs text-slate-600">{detail}</p>
        {i < stages.length - 1 && <ArrowDown aria-hidden className="absolute bottom-1 right-1 h-4 w-4 text-slate-400 sm:hidden" />}
        {i < stages.length - 1 && <span aria-hidden className="absolute bottom-1 right-2 hidden text-slate-400 sm:block">{i % 3 === 2 ? "↴" : "→"}</span>}
      </li>)}
    </ol>
    <p className="mt-4 rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-900"><strong>HQ registry:</strong> CRM + projects + knowledge + software. Review results and feed learnings into the next cycle.</p>
  </section>;
}

function ImportPanel() {
  const [text, setText] = useState("");
  const [reviewed, setReviewed] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function send(dryRun: boolean) {
    setError("");
    setBusy(true);
    try {
      if (!dryRun && reviewed !== text) throw new Error("Run a preview for this exact JSON first.");
      const data = JSON.parse(text);
      const payload = hqImportSchema.parse({ ...data, dryRun });
      const response = await fetch("/api/hq/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Import failed");
      setReport(result.data);
      setReviewed(dryRun ? text : "");
      if (!dryRun) router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Import failed"); }
    finally { setBusy(false); }
  }
  return <details className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <summary className="cursor-pointer font-semibold">Import source inventory (admin)</summary>
    <p className="mt-2 text-sm text-slate-600">Upload or paste the private JSON inventory. Preview first, then import. Existing records cannot be overwritten or have their visibility silently broadened. Source access permissions still apply.</p>
    <label className="mt-3 block text-xs font-medium text-slate-600">JSON file
      <input type="file" accept=".json,application/json" className="ml-2" onChange={(e) => {
        const f = e.target.files?.[0]; setReviewed(""); setReport(null); setError("");
        if (f && f.size > 4 * 1024 * 1024) { setError("File exceeds 4 MB. Split it."); return; }
        if (f) void f.text().then(setText);
      }} />
    </label>
    <label className="mt-3 block text-sm font-medium">Import JSON
      <textarea value={text} onChange={(e) => { setText(e.target.value); setReviewed(""); setReport(null); }} rows={6} className="mt-1 w-full rounded-lg border border-slate-300 p-3 font-mono text-xs" placeholder='{"records":[{"externalId":"example-001","source":"manual","kind":"DOCUMENT","title":"Example reference","visibility":"OWNER_ONLY"}]}' />
    </label>
    {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {report && <div aria-live="polite" className="mt-3 rounded-lg bg-slate-100 p-3 text-sm">
      <strong>{report.dryRun ? "Preview" : "Import result"}:</strong> {report.requested} requested · {report.newRecords} new · {report.unchanged} unchanged · {report.conflicts.length} conflicts · {report.inserted} inserted.
      {report.conflicts.length > 0 && <p className="mt-1 text-rose-700">Resolve the existing source ID conflicts before importing. No updates made.</p>}
    </div>}
    <div className="mt-4 flex flex-wrap gap-2">
      <button disabled={busy || !text.trim()} onClick={() => void send(true)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50">Preview / dry run</button>
      <button disabled={busy || !report?.dryRun || reviewed !== text || report.conflicts.length !== 0} onClick={() => void send(false)} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Commit reviewed import</button>
    </div>
  </details>;
}

function AccessEditor({ record }: { record: RecordRow }) {
  const [department, setDepartment] = useState<DepartmentKey | "">(isDepartmentKey(record.department) ? record.department : "");
  const [visibility, setVisibility] = useState<(typeof registryVisibility)[number]>(registryVisibility.includes(record.visibility as (typeof registryVisibility)[number]) ? record.visibility as (typeof registryVisibility)[number] : "OWNER_ONLY");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  async function save() {
    if (!confirmed) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/hq/${encodeURIComponent(record.id)}/visibility`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ department: department || null, visibility, confirmed }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Access change failed");
      setMessage("Record access updated."); setConfirmed(false); router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Access change failed"); }
    finally { setBusy(false); }
  }
  return <details className="mt-3 rounded-lg border border-slate-200 p-3">
    <summary className="cursor-pointer text-xs font-semibold text-teal-800">Review / change access</summary>
    <p className="mt-2 text-xs text-slate-600">Only grant access after reviewing the original source audience and this record&apos;s title, summary and link. This does not change the source provider&apos;s permissions.</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <label className="text-xs">Visibility <select value={visibility} onChange={(e) => { setVisibility(e.target.value as (typeof registryVisibility)[number]); setConfirmed(false); }} className={filterClass}>{registryVisibility.map((v) => <option key={v} value={v}>{v.replaceAll("_", " ")}</option>)}</select></label>
      <label className="text-xs">Department <select value={department} onChange={(e) => { setDepartment(e.target.value as DepartmentKey | ""); setConfirmed(false); }} className={filterClass}><option value="">Unassigned</option>{departmentKeys.map((key) => <option key={key} value={key}>{departmentLabels[key]}</option>)}</select></label>
    </div>
    <label className="mt-3 flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>I verified that the chosen audience is permitted to see this record and its source reference.</span></label>
    <button disabled={busy || !confirmed || (visibility === "DEPARTMENT" && !department)} onClick={() => void save()} className="mt-3 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">Save confirmed access</button>
    {message && <p aria-live="polite" className="mt-2 text-xs text-slate-700">{message}</p>}
  </details>;
}

export function HqWorkspace({ initialRecords, canImport, scope }: { initialRecords: RecordRow[]; canImport: boolean; scope?: DepartmentKey }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("ALL");
  const [query, setQuery] = useState("");
  const [dept, setDept] = useState<string>(scope ?? "");
  const [evidence, setEvidence] = useState("");
  const filtered = useMemo(() => initialRecords.filter((r) =>
    (tab === "ALL" || r.kind === tab) && (!dept || relevant(r,dept)) &&
    (!evidence || r.evidence === evidence) &&
    [r.title, r.summary, r.source, r.externalId].some((str) => str.toLowerCase().includes(query.toLowerCase())),
  ), [initialRecords, tab, query, dept, evidence]);
  return <div className="space-y-6">
    <div className="grid gap-3 sm:grid-cols-3">
      {[["DOCUMENT", BookOpen], ["PROJECT", Briefcase], ["SOFTWARE", Code2]].map(([k, Icon]) => {
        const I = Icon as typeof BookOpen;
        const key = k as (typeof registryKinds)[number];
        return <button key={key} onClick={() => setTab(key)} className="rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm hover:border-teal-500">
          <I className="h-5 w-5 text-teal-700" /><p className="mt-2 text-2xl font-bold">{initialRecords.filter((r) => r.kind === key).length}</p><p className="text-sm text-slate-600">{labels[key]}</p>
        </button>;
      })}
    </div>
    {scope && <ClientHistory items={historyFrom(initialRecords,scope)} dept={scope} scoped />}
    <Workflow />
    {canImport && <ImportPanel />}
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap gap-2" aria-label="Record types">
        {tabs.map((t) => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)} className={`rounded-full border px-3 py-1.5 text-sm font-medium ${tab === t ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-100"}`}>{labels[t]}</button>)}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <label className="flex flex-1 items-center gap-2 rounded-lg border border-slate-300 px-3"><Search className="h-4 w-4 text-slate-400" /><input aria-label="Search registry" placeholder="Search sources, titles, summaries…" className="w-full py-2 text-sm outline-none" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <select aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)} className={filterClass}><option value="">All accessible records</option>{departmentKeys.filter(k=>!scope || k===scope).map((key) => <option key={key} value={key}>{departmentLabels[key]}</option>)}</select>
        <select aria-label="Evidence status" value={evidence} onChange={(e) => setEvidence(e.target.value)} className={filterClass}><option value="">All evidence</option>{["VERIFIED", "REPORTED", "PROPOSAL", "PENDING_ACCESS", "UNKNOWN"].map((s) => <option value={s} key={s}>{s.replaceAll("_", " ")}</option>)}</select>
      </div>
      <p className="mt-3 text-xs text-slate-500">{filtered.length} matching records, based on your access. Public portfolio claims do not independently establish completion.</p>
      <ul className="mt-3 divide-y divide-slate-100">
        {filtered.map((r) => <li key={r.id} className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{r.title}</h3>
            {r.sourceUrl && <a href={r.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline">Original source <ArrowUpRight className="h-3.5 w-3.5" /></a>}
          </div>
          <div className="mt-1 flex flex-wrap gap-2 text-xs text-slate-500">
            <span>{r.kind}</span><span>· {r.source}</span><span>· {isDepartmentKey(r.department) ? departmentLabels[r.department] : "Unassigned"}</span>
            <span className="rounded bg-slate-100 px-1.5">{r.evidence.replaceAll("_", " ")}</span>
            {canImport && <span className="rounded bg-slate-100 px-1.5">{r.visibility.replaceAll("_", " ")}</span>}
          </div>
          {r.summary && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{r.summary}</p>}
          {canImport && <AccessEditor key={`${r.id}:${r.department}:${r.visibility}`} record={r} />}
        </li>)}
      </ul>
      {!filtered.length && <p className="mt-4 rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">No matching records. The registry shows only authorized sources and may still be awaiting import.</p>}
    </section>
  </div>;
}
