import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import type { AuthedUser } from "@/server/session-user";
import { validateDirectory, visibleResources } from "./company-policy";

export async function directory(user: AuthedUser) {
  const db = getDb();
  const [state] = await db.execute<{ ready: boolean }>(sql`
    select exists(select 1 from pg_namespace where nspname='company_internal') as ready`);
  const admin = user.role === "ADMIN";
  const members = admin && state.ready ? Array.from(await db.execute<{ email: string; department: string; role: string }>(sql`
    select a.email, a.role, coalesce(m.department,'') department from public.allowed_emails a
    left join company_internal.membership m using(org_id,email)
    where a.org_id=${user.orgId} and a.role in ('MEMBER','MANAGER') order by a.email`)) : [];
  if (!state.ready) {
    const raw = admin && user.orgId === "default"
      ? await readFile(process.cwd() + "/company-private.json", "utf8").catch(() => "[]") : "[]";
    return { rows: validateDirectory(JSON.parse(raw)), members, ready: false, department: "" };
  }
  const [record] = await db.execute<{ resources: unknown; department: string }>(sql`
    select d.resources, coalesce(m.department,'') department from company_internal.directory d
    left join company_internal.membership m on m.org_id=d.org_id and m.email=${user.email.trim().toLowerCase()}
    where d.org_id=${user.orgId}`);
  const department = record?.department ?? "";
  return { rows: visibleResources(validateDirectory(record?.resources ?? []), user.role, department),
    members, ready: Boolean(record), department };
}
