import { readFileSync } from "node:fs";
import { validateDirectory } from "../src/server/company-policy.ts";
import postgres from "postgres";

const rows = validateDirectory(JSON.parse(readFileSync("company-private.json", "utf8")));
if (!rows.length) throw Error("Empty snapshot");
console.log(rows.length, "verified source references");
if (process.argv.includes("--apply")) {
  const endpoint = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const ref = "ravsydnknqlizwndtpnu";
  const target = endpoint && new URL(endpoint);
  const expected = ref + ".supabase.co";
  if (!target || new URL(process.env.SUPABASE_URL || "https://invalid").hostname !== expected
    || !(target.hostname === "db." + expected ||
      (target.hostname.endsWith(".pooler.supabase.com") && target.username.endsWith("." + ref)))) {
    throw Error("Check the ReShuffle database target");
  }
  const sql = postgres(endpoint, { max: 1, prepare: false, ssl: "require", connect_timeout: 6 });
  try {
    await sql.begin(async tx => {
      await tx`create schema if not exists company_internal`;
      await tx`create table if not exists company_internal.directory (
        org_id text primary key, resources jsonb not null)`;
      await tx`create table if not exists company_internal.membership (
        org_id text not null, email text references public.allowed_emails(email) on delete cascade,
        department text not null, primary key(org_id,email))`;
      await tx`alter table company_internal.directory enable row level security`;
      await tx`alter table company_internal.membership enable row level security`;
      await tx`insert into company_internal.directory values ('default', ${tx.json(rows)})
        on conflict (org_id) do update set resources = excluded.resources`;
    });
    console.log("Directory imported");
  } finally { await sql.end(); }
}
