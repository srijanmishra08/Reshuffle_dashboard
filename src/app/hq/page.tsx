import { DepartmentLogins } from "./department-logins";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/authz";
import { getDb } from "@/server/db/client";
import { homeFor, HQ_ACCESS } from "@/server/roles";
import { listHq } from "@/server/services/hq";
import { HqWorkspace } from "@/components/hq/hq-workspace";
import { SignOutButton } from "@/components/sign-out-button";
import { departmentLabels } from "@/lib/hq-types";

export const dynamic = "force-dynamic";

export default async function HqPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=%2Fhq");
  if (!HQ_ACCESS.includes(user.role)) redirect(homeFor(user.role));
  const result = await listHq(getDb(), user);
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-8">
      <div className="mx-auto max-w-7xl">
        <header className="mb-8 flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            <div className="text-xs font-semibold uppercase tracking-[.18em] text-slate-500">ReShuffle OS · Operating system</div>
            <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Company HQ</h1>
            <p className="mt-2 text-sm text-slate-600">Documents, project history, software and the workflow in one place.</p>
            <p className="mt-3 text-xs text-slate-500">Access: {user.role === "DEPARTMENT" && user.department ? departmentLabels[user.department] : user.role === "ADMIN" ? "Founder / admin" : "Company-shared sources"}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {user.role !== "DEPARTMENT" && <Link href="/" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium">Dashboard</Link>}
            {user.role === "ADMIN" && <Link href="/access" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium">Manage logins</Link>}
            <div><SignOutButton /></div>
          </div>
        </header>
        {user.role === "ADMIN" && <DepartmentLogins />}
        {result.ok ? <HqWorkspace scope={user.role === "DEPARTMENT" ? user.department : undefined} initialRecords={result.data.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))} canImport={user.role === "ADMIN"} /> : <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4">{result.error}</p>}
      </div>
    </main>
  );
}
