"use client";

import Link from "next/link";
import { useState } from "react";
import { groupHistory, type HistoryItem } from "@/lib/client-history";
import type { DepartmentKey } from "@/lib/hq-types";

const views = {
  sales: ["Sales references", "Find a similar brief before quoting. Published examples do not count as won deals.", "Review leads", "/outreach"],
  crm: ["Client history", "Match earlier work to an account before adding a company. Only CRM entries have a lifecycle.", "Follow-ups", "/follow-ups"],
  finance: ["Invoice reconciliation", "Compare recorded invoices with handover notes. Review notes never change the ledger.", "Invoice register", "/invoices"],
  marketing: ["Campaign archive", "Find formats, creative references and reported results before planning a new post.", "Open calendar", "/marketing"],
  delivery: ["Project handovers", "Check recorded project status and acceptance steps. Published work alone does not confirm sign-off.", "Open projects", "/projects"],
  admin: ["Handover and ownership", "Review approval responsibilities, documentation and outstanding handovers.", "Open documents", "/docs"],
};

export function ClientHistory({ items, dept, compact=false, scoped=false }: {
  items: HistoryItem[]; dept: DepartmentKey; compact?: boolean; scoped?: boolean;
}) {
  const [query,setQuery] = useState("");
  const [flagged,setFlagged] = useState(false);
  const [heading,summary,action,path] = views[dept];
  if (!items.length) return null;
  const groups = groupHistory(flagged ? items.filter(x => x.attention) : items,query);
  return <details open={!compact} className="my-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
    <summary className="cursor-pointer font-semibold text-slate-900">{heading} <span className="ml-2 text-xs font-normal text-slate-500">{items.length} entries</span></summary>
    <p className="my-3 text-sm text-slate-600">{summary}</p>
    <div className="flex flex-wrap items-center gap-3">
      <input type="search" placeholder="Find a client, project or reference" aria-label={heading} value={query} onChange={e=>setQuery(e.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-slate-300 p-2 text-sm" />
      {items.some(x=>x.attention) && <label className="text-sm"><input type="checkbox" checked={flagged} onChange={e=>setFlagged(e.target.checked)} /> Needs review</label>}
      {!scoped && <Link href={path} className="text-sm font-medium text-teal-800 underline">{action}</Link>}
    </div>
    <ul className="mt-3 grid items-start gap-2 lg:grid-cols-2">
      {groups.map(group => <li key={group[0].client} className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <details open={Boolean(query) || flagged || groups.length === 1}>
          <summary className="cursor-pointer text-sm font-semibold">
            {group[0].client} <span className="font-normal text-slate-500"> · {group.length}</span>
            {group.some(x=>x.attention) && <span className="ml-2 text-xs text-amber-800">Review</span>}
            <span className="mt-1 block truncate text-xs font-normal text-slate-600">{group.find(x=>x.attention)?.title ?? group[0].title}</span>
          </summary>
          {group.map((item,i) => <article key={i} className="mt-3 border-t border-slate-200 pt-3 text-sm [overflow-wrap:anywhere]">
            <p className="text-xs font-medium text-teal-800">{item.label}</p>
            <h4 className="font-semibold">{item.title}</h4>
            <p className="my-1 whitespace-pre-line text-slate-600">{item.detail}</p>
            {item.href && (item.href.startsWith("/") ? <Link href={item.href} className="text-teal-800 underline">Open record →</Link> :
              <a className="text-teal-800 underline" href={item.href} target="_blank" rel="noreferrer">Original source ↗</a>)}
          </article>)}
        </details>
      </li>)}
    </ul>
    {!groups.length && <p className="mt-3 text-sm">No matches. <button className="underline" onClick={()=>{setQuery("");setFlagged(false)}}>Reset filters</button></p>}
  </details>;
}
