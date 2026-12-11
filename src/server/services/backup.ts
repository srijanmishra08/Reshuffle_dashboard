import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { supabaseBackupStorage, type BackupStorage } from "@/server/lib/storage";

export const BACKUP_BUCKET = "db-backups";
export const BACKUP_PREFIX = "daily";
export const KEEP_DAYS = 30;
/** Tables that only hold short-lived sign-in state; a restore does not need them. */
const SKIP_TABLES = new Set(["session", "verification", "rate_limits"]);

type Row = { name: string };

export function backupFileName(now: Date): string {
  return `${now.toISOString().slice(0, 10)}.json.gz`;
}

/** Backup files whose date (from the name) is older than `keepDays` before `now`. */
export function expiredBackups(names: string[], now: Date, keepDays = KEEP_DAYS): string[] {
  const cutoff = now.getTime() - keepDays * 86_400_000;
  return names.filter((path) => {
    const m = /(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(path);
    return m ? Date.parse(`${m[1]}T00:00:00Z`) < cutoff : false;
  });
}

/**
 * Dumps every public table as JSON (one `to_jsonb` object per row), gzips it, stores it in the private
 * backup bucket and deletes files older than 30 days. Restore: see docs/RUNBOOK.md.
 */
export async function runBackup(db: Db, storage: BackupStorage = supabaseBackupStorage, now = new Date()) {
  const tableRows = (await db.execute(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`
  )) as unknown as Row[] | { rows: Row[] };
  const names = (Array.isArray(tableRows) ? tableRows : tableRows.rows).map((r) => r.name).filter((n) => !SKIP_TABLES.has(n) && !n.startsWith("__"));

  const tables: Record<string, unknown[]> = {};
  let rows = 0;
  for (const name of names) {
    const res = (await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t`)) as unknown as
      | { row: unknown }[]
      | { rows: { row: unknown }[] };
    const list = (Array.isArray(res) ? res : res.rows).map((r) => r.row);
    tables[name] = list;
    rows += list.length;
  }

  const body = gzipSync(Buffer.from(JSON.stringify({ takenAt: now.toISOString(), tables })));
  await storage.ensureBucket(BACKUP_BUCKET);
  const path = `${BACKUP_PREFIX}/${backupFileName(now)}`;
  await storage.put(BACKUP_BUCKET, path, body, "application/gzip");

  const existing = await storage.list(BACKUP_BUCKET, BACKUP_PREFIX);
  const removed = expiredBackups(existing, now);
  for (const old of removed) await storage.remove(BACKUP_BUCKET, old);

  return { path, tables: names.length, rows, bytes: body.length, removed: removed.length };
}
