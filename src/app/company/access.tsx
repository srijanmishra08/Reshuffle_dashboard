import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { requireRole } from "@/server/authz";
import { ADMIN_ONLY } from "@/server/roles";
import { getDb } from "@/server/db/client";
import { departments } from "@/server/company-policy";

async function assign(form: FormData) {
  "use server";
  const guard = await requireRole(ADMIN_ONLY);
  if (!guard.ok) throw Error("Admin access required");
  const org = guard.user.orgId;
  const email = String(form.get("email"));
  const department = String(form.get("department"));
  if (department === "") {
    await getDb().execute(sql`delete from company_internal.membership where org_id=${org} and email=${email}`);
  } else {
    if (!departments.includes(department)) throw Error("Invalid department");
    const updated = await getDb().execute(sql`
      insert into company_internal.membership (org_id,email,department)
      select org_id,email,${department} from public.allowed_emails where org_id=${org} and email=${email}
      and (role='MANAGER' or (role='MEMBER' and ${department}::text <> 'Finance'))
      on conflict (org_id,email) do update set department=excluded.department returning email`);
    if (!updated.length) throw Error("No eligible staff account");
  }
  revalidatePath("/company");
}

export function Access({ members }: { members: { email: string; role: string; department: string }[] }) {
  return <details className="mb-5 rounded-xl border border-slate-200 p-4 text-sm">
    <summary className="cursor-pointer font-semibold">Department access · {members.length} eligible accounts</summary>
    <p className="my-3">Assignments apply to this directory. Admins see every source. Finance requires a manager. Leadership and personal Library links stay with admins.</p>
    {members.map(member => <form action={assign} key={member.email} className="flex flex-wrap items-center gap-3 border-t border-slate-200 py-2">
      <input type="hidden" name="email" value={member.email} />
      <label className="flex flex-1 flex-wrap items-center justify-between gap-2">{member.email} · {member.role}
        <select name="department" defaultValue={member.department} className="rounded border p-2">
          <option value="">Shared only</option>
          {departments.filter(d => d !== "Finance" || member.role === "MANAGER").map(d => <option key={d}>{d}</option>)}
        </select>
      </label>
      <button className="rounded bg-slate-900 px-3 py-2 text-white">Save</button>
    </form>)}
  </details>;
}
