import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { createTestDb } from "@/test/db";
import type { Db } from "@/server/db/client";
import type { BackupStorage } from "@/server/lib/storage";
import { createCompany } from "../companies";
import { backupFileName, expiredBackups, runBackup } from "../backup";

let db: Db;
let cleanup: () => void;

function fakeStorage(existing: string[] = []) {
  const files = new Map<string, Buffer>();
  const removed: string[] = [];
  const storage: BackupStorage = {
    async ensureBucket() {},
    async put(bucket, path, body) {
      files.set(`${bucket}/${path}`, body);
    },
    async list() {
      return existing;
    },
    async remove(_bucket, path) {
      removed.push(path);
    },
  };
  return { storage, files, removed };
}

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
});
afterAll(() => cleanup());

describe("backup", () => {
  it("names files by date and picks only those older than 30 days", () => {
    const now = new Date("2026-12-11T03:00:00Z");
    expect(backupFileName(now)).toBe("2026-12-11.json.gz");
    const old = ["daily/2026-11-10.json.gz", "daily/2026-11-12.json.gz", "daily/2026-12-10.json.gz", "daily/notes.txt"];
    expect(expiredBackups(old, now)).toEqual(["daily/2026-11-10.json.gz"]);
  });

  it("writes every table to one gzip file and deletes expired ones", async () => {
    const r = await createCompany(db, { orgId: "default", userId: "u1" }, { name: "Backup Test Co" } as never);
    expect(r.ok).toBe(true);
    const { storage, files, removed } = fakeStorage(["daily/2026-01-01.json.gz", "daily/2026-12-10.json.gz"]);
    const out = await runBackup(db, storage, new Date("2026-12-11T03:00:00Z"));
    expect(out.path).toBe("daily/2026-12-11.json.gz");
    expect(removed).toEqual(["daily/2026-01-01.json.gz"]);
    const dump = JSON.parse(gunzipSync(files.get("db-backups/daily/2026-12-11.json.gz")!).toString());
    expect(dump.tables.companies.some((c: { name: string }) => c.name === "Backup Test Co")).toBe(true);
    expect(dump.tables.session).toBeUndefined();
    expect(out.tables).toBe(Object.keys(dump.tables).length);
  });
});
