import Link from "next/link";
import { DashboardShell } from "@/components/dashboard-shell";
import { requirePageRole } from "@/server/authz";
import { STAFF } from "@/server/roles";
import { listHq } from "@/server/services/hq";
import { getDb } from "@/server/db/client";
import type { Resource } from "@/server/company-policy";
import portfolio from "./portfolio.json";


const flow = [
  [["Clients", "/crm", "Qualify the brief"], ["Sales", "/sales", "Agree scope and terms"]],
  [["Freelancers", "/freelancers", "Staff the team"], ["Projects", "/projects", "Set milestones"]],
  [["Engineering", "/app-dev", "Build and test"], ["Marketing", "/marketing", "Produce campaigns"], ["Events", "/events", "Run activations"]],
  [["Delivery", "/projects", "Review and obtain sign-off"]],
  [["Finance", "/invoices", "Invoice and reconcile"], ["Documentation", "/docs", "Archive and hand over"]],
];

function Workflow() {
  return <details open className="mb-5 rounded-2xl bg-slate-950 p-5 text-white">
    <summary className="cursor-pointer font-semibold">From client brief to handover</summary>
    <p className="my-3 text-xs text-slate-300">Typical workflow · choose the delivery teams required by the scope</p>
    {flow.map((group, i) => <div key={i}>
      {i > 0 && <div aria-hidden className="text-center text-teal-300">↓</div>}
      <div className="flex flex-wrap justify-center gap-2">
        {group.map(([label, path, task]) => <Link key={label} href={path}
          className="min-w-32 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-center hover:border-teal-400">
          <span className="block text-sm font-semibold text-teal-200">{label} ↗</span>
          <span className="text-xs text-slate-200">{task}</span>
        </Link>)}
      </div>
    </div>)}
  </details>;
}

export default async function Company({ searchParams }: { searchParams: Promise<{ source?: string; q?: string }> }) {
  const user = await requirePageRole(STAFF, "/company");
  if (!user) return <p>Internal staff access required.</p>;
  const result = await listHq(getDb(),user);
  const rows: Resource[] = result.ok ? result.data.filter(r=>r.source !== "reshxffle.com").map(r=>({
    title:r.title, source:({drive:"Drive",github:"GitHub",notion:"Notion",library:"Library"} as Record<string,string>)[r.source] ?? r.source,
    department:r.department ?? "Unassigned", url:r.sourceUrl ?? "/hq", detail:r.summary
  })) : [];
  const published = result.ok ? result.data.filter(r=>r.source === "reshxffle.com").map(r=>{
    const match = portfolio.find(p=>p.title === r.title);
    return {title:r.title,detail:match?.detail ?? r.summary,url:r.sourceUrl ?? "/hq",source:"Portfolio",
      site:match?.site,caseStudy:match?.caseStudy,department:"Shared"};
  }) : [];
  const all: Resource[] = [...published, ...rows];
  const params = await searchParams;
  const sources = ["All", ...new Set(all.map(r => r.source))];
  const selected = params.source && sources.includes(params.source) ? params.source : "All";
  const query = typeof params.q === "string" ? params.q.trim() : "";
  const matches = all.filter(r => [r.title,r.department,r.detail,r.source].join(" ").toLowerCase().includes(query.toLowerCase()));
  const results = matches.filter(r => selected === "All" || r.source === selected);
  return <DashboardShell title="Company" subtitle="ReShuffle workflow and live HQ directory">
    <Workflow />
    <Link className="mb-4 inline-block text-teal-800 underline" href="/hq">Open HQ and review sources →</Link>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-semibold">Directory · {results.length}</h3>
      <span className="text-sm text-slate-600">{user.role}</span>
    </div>
    <p className="mt-1 text-sm text-slate-600">Published work is separate from delivery status. Linked sources retain their own permissions.</p>
    <form className="my-4 flex gap-2">
      <input type="hidden" name="source" value={selected} />
      <input type="search" name="q" defaultValue={query} aria-label="Search directory" placeholder="Search projects, files or teams"
        className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <button className="rounded-lg bg-teal-800 px-4 text-sm text-white">Search</button>
    </form>
    <nav aria-label="Filter sources" className="mb-4 flex flex-wrap gap-2">
      {sources.map(s => <Link key={s} href={{pathname:"/company",query:{source:s,q:query}}} aria-current={selected === s ? "page" : undefined}
        className={"rounded-full px-3 py-1 text-xs font-medium " + (selected === s ? "bg-slate-900 text-white" : "bg-slate-100")}>
        {s} · {matches.filter(r => s === "All" || r.source === s).length}</Link>)}
    </nav>
    {!results.length && <Link href="/company" className="underline">No matches. Clear search and filters</Link>}
    <ul className="grid gap-3 lg:grid-cols-2">
      {results.map(r => <li key={r.source+r.department+r.title+r.url+r.detail} className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 [overflow-wrap:anywhere]">
        <small className="font-medium text-teal-800">{r.source} · {r.department}</small>
        <h4 className="my-1 font-semibold">{r.title}</h4>
        <p className="mb-3 text-sm text-slate-600">{r.detail}</p>
        <div className="mt-auto flex gap-4 text-sm font-semibold text-teal-800 underline">
          <a href={r.url} rel="noreferrer" target="_blank">{r.caseStudy ? "Case study" : r.source === "Portfolio" ? "Portfolio" : "Open source"} ↗</a>
          {r.site && <a href={r.site} rel="noreferrer" target="_blank">Website ↗</a>}
        </div>
      </li>)}
    </ul>
  </DashboardShell>;
}
