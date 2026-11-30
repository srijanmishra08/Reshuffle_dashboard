/**
 * Usage:
 *   npx tsx scripts/import-notion.ts <export-dir> [--only=clients,meetings,leads,goals,transactions,events]
 *     [--goal-month=YYYY-MM] [--dry-run]
 *
 * <export-dir> is an unzipped Notion "Markdown & CSV" export kept OUTSIDE this repo.
 * CSV files are found by name (case-insensitive, see `filePatterns`). Re-running is safe: rows are keyed on a
 * stable id (see src/server/import/notion.ts and notion-extras.ts). Prints counts and row numbers only,
 * never names, amounts or contact details. `--goal-month` is used for goals that have no dates.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/server/db/schema";
import { importKinds, importNotion, type ImportInput, type ImportKind } from "../src/server/import/notion";

/** Which export file feeds which kind. Notion names files "<Database title> <id>.csv" (and "_all.csv"). */
const filePatterns: Record<ImportKind, { include: RegExp; exclude?: RegExp }> = {
  clients: { include: /client/i, exclude: /reference|crm/i },
  meetings: { include: /meeting/i },
  leads: { include: /reference client|leads?\b/i },
  goals: { include: /goal/i },
  transactions: { include: /transaction/i },
  events: { include: /event management|^events?\b/i, exclude: /team|registration/i },
};

function findCsvs(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return findCsvs(full);
    return entry.toLowerCase().endsWith(".csv") ? [full] : [];
  });
}

async function main() {
  const args = process.argv.slice(2);
  const dir = args.find((arg) => !arg.startsWith("--"));
  const dryRun = args.includes("--dry-run");
  const only = args.find((arg) => arg.startsWith("--only="))?.slice(7).split(",") ?? importKinds;
  const goalMonth = args.find((arg) => arg.startsWith("--goal-month="))?.slice(13);

  if (!dir) {
    throw new Error("Pass the path to the unzipped Notion export directory.");
  }
  if (resolve(dir).startsWith(resolve(process.cwd()))) {
    throw new Error("Keep the Notion export outside this repository (it contains client data).");
  }
  if (goalMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(goalMonth)) {
    throw new Error("--goal-month must look like 2026-04.");
  }
  const databaseUrl = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DIRECT_URL or DATABASE_URL is required (use --dry-run first).");
  }

  const csvs = findCsvs(resolve(dir));
  const input: ImportInput = {};

  for (const kind of importKinds) {
    if (!only.includes(kind)) continue;
    const { include, exclude } = filePatterns[kind];
    // Prefer the "_all" export when Notion produced both.
    const matches = csvs
      .filter((file) => include.test(basename(file)) && !(exclude && exclude.test(basename(file))))
      .sort((a, b) => Number(/_all/i.test(b)) - Number(/_all/i.test(a)));
    if (matches[0]) {
      input[kind] = readFileSync(matches[0], "utf8");
      if (matches.length > 1) console.warn(`${kind}: ${matches.length} matching files, used the first`);
    } else {
      console.warn(`No CSV found for ${kind}`);
    }
  }

  const client = postgres(databaseUrl, { max: 1, ssl: "require" });
  const report = await importNotion(drizzle(client, { schema }), input, { dryRun, goalMonth });

  console.log(dryRun ? "DRY RUN (nothing written)" : "IMPORT COMPLETE");
  for (const kind of importKinds) {
    if (!only.includes(kind)) continue;
    const r = report[kind];
    console.log(`${kind}: created ${r.created}, updated ${r.updated}, skipped ${r.skipped}`);
    r.warnings.forEach((warning) => console.log(`  - ${warning}`));
  }
  await client.end();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
