import { gunzipSync, gzipSync } from "node:zlib";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import type { BackupStorage } from "@/server/lib/storage";
import { chunk, orderTablesByForeignKeys } from "@/server/ops/copy-database";

export const BACKUP_BUCKET = "database-backups";
export const BACKUP_PREFIX = "daily";
export const KEEP_DAYS = 30;

/** Sign-in state is not business data: restoring it would revive sessions and OAuth tokens. */
const EXCLUDED = new Set(["session", "account", "verification", "rate_limits"]);

type AnyTable = PgTable;
type BackupFile = { version: 1; takenAt: string; tables: Record<string, unknown[]> };

function backedUpTables(): { name: string; table: AnyTable }[] {
  const out: { name: string; table: AnyTable }[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const name = getTableConfig(value).name;
    if (!EXCLUDED.has(name)) out.push({ name, table: value });
  }
  return out;
}

function replacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? { $bigint: value.toString() } : value;
}

/** Turns the JSON back into what the columns expect: timestamps become Dates, bigints become bigints. */
function revive(table: AnyTable, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const [key, col] of Object.entries(table as unknown as Record<string, { dataType?: string }>)) {
    const v = out[key];
    if (v === null || v === undefined || typeof col !== "object" || !col?.dataType) continue;
    if (col.dataType === "date" && typeof v === "string") out[key] = new Date(v);
    else if (v && typeof v === "object" && "$bigint" in v) out[key] = BigInt((v as { $bigint: string }).$bigint);
  }
  return out;
}

export function backupPath(day: string): string {
  return `${BACKUP_PREFIX}/${day}.json.gz`;
}

/** Reads every table (all organisations) into one gzipped JSON file. */
export async function createBackupFile(db: Db, now: Date): Promise<{ file: Buffer; rows: number; tables: number }> {
  const tables: Record<string, unknown[]> = {};
  let rows = 0;
  for (const { name, table } of backedUpTables()) {
    const data = await db.select().from(table);
    tables[name] = data;
    rows += data.length;
  }
  const body: BackupFile = { version: 1, takenAt: now.toISOString(), tables };
  return { file: gzipSync(Buffer.from(JSON.stringify(body, replacer))), rows, tables: Object.keys(tables).length };
}

/** Deletes backups older than `KEEP_DAYS`. Files whose name is not a date are left alone. */
export async function pruneBackups(storage: BackupStorage, now: Date): Promise<string[]> {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const removed: string[] = [];
  for (const name of await storage.list(BACKUP_BUCKET, BACKUP_PREFIX)) {
    const day = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(name)?.[1];
    if (day && day < cutoff) {
      await storage.remove(BACKUP_BUCKET, `${BACKUP_PREFIX}/${name}`);
      removed.push(name);
    }
  }
  return removed;
}

export async function runBackup(db: Db, storage: BackupStorage, now = new Date()) {
  const { file, rows, tables } = await createBackupFile(db, now);
  await storage.ensureBucket(BACKUP_BUCKET);
  const path = backupPath(now.toISOString().slice(0, 10));
  await storage.put(BACKUP_BUCKET, path, file, "application/gzip");
  const pruned = await pruneBackups(storage, now);
  return { path, bytes: file.length, rows, tables, pruned };
}

/**
 * Loads a backup file into a database whose backed-up tables are all empty (a fresh project with the
 * migrations applied). Refuses otherwise, so a restore can never mix with or overwrite live data.
 */
export async function restoreBackup(db: Db, file: Buffer): Promise<{ tables: number; rows: number }> {
  const body = JSON.parse(gunzipSync(file).toString()) as BackupFile;
  if (body.version !== 1) throw new Error(`Unknown backup version ${body.version}`);

  const known = new Map(backedUpTables().map((t) => [t.name, t.table]));
  for (const [name, table] of known) {
    const existing = await db.select().from(table).limit(1);
    if (existing.length > 0) throw new Error(`Refusing to restore: table ${name} already has rows`);
  }

  const fks = [...known.values()].flatMap((t) =>
    getTableConfig(t).foreignKeys.map((fk) => ({ table: getTableConfig(t).name, references: getTableConfig(fk.reference().foreignTable).name }))
  );
  const order = orderTablesByForeignKeys([...known.keys()], fks);

  let rows = 0;
  await db.transaction(async (tx) => {
    for (const name of order) {
      const data = body.tables[name] as Record<string, unknown>[] | undefined;
      if (!data?.length) continue;
      const table = known.get(name)!;
      for (const part of chunk(data, 200)) await tx.insert(table).values(part.map((r) => revive(table, r)));
      rows += data.length;
    }
  });
  return { tables: order.length, rows };
}
