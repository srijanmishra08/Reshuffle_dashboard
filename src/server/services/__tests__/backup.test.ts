import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import { schema, type Db } from "@/server/db/client";
import type { BackupStorage } from "@/server/lib/storage";
import { createCompany } from "../companies";
import { BACKUP_BUCKET, createBackupFile, pruneBackups, restoreBackup, runBackup } from "../backup";

const ctx = { orgId: "default", userId: "admin-1" };
let db: Db;
let cleanup: () => void;

function fakeStorage() {
  const files = new Map<string, Buffer>();
  const storage: BackupStorage = {
    async put(bucket, path, body) {
      files.set(`${bucket}/${path}`, body);
    },
    async get(bucket, path) {
      return files.get(`${bucket}/${path}`) ?? null;
    },
    async remove(bucket, path) {
      files.delete(`${bucket}/${path}`);
    },
    async ensureBucket() {},
    async list(bucket, prefix) {
      return [...files.keys()].filter((k) => k.startsWith(`${bucket}/${prefix}/`)).map((k) => k.slice(`${bucket}/${prefix}/`.length));
    },
  };
  return { storage, files };
}

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
  await db.insert(schema.orgSettings).values({ orgId: "default", legalName: "Test Studio", address: "1 Example Road", stateCode: "22", gstin: "22AAAAA0000A1Z5", signatoryName: "A Signer" });
  const made = await createCompany(db, ctx, { name: "Fake Traders" });
  if (!made.ok) throw new Error(made.error);
});
afterAll(() => cleanup());

describe("backup", () => {
  it("saves a dated file, leaves out sign-in tables and prunes old copies", async () => {
    const { storage, files } = fakeStorage();
    files.set(`${BACKUP_BUCKET}/daily/2026-01-01.json.gz`, Buffer.from("old"));
    files.set(`${BACKUP_BUCKET}/daily/2026-12-01.json.gz`, Buffer.from("recent"));
    files.set(`${BACKUP_BUCKET}/daily/notes.txt`, Buffer.from("keep"));

    const result = await runBackup(db, storage, new Date("2026-12-10T03:30:00Z"));
    expect(result.path).toBe("daily/2026-12-10.json.gz");
    expect(result.pruned).toEqual(["2026-01-01.json.gz"]);
    expect(files.has(`${BACKUP_BUCKET}/daily/2026-12-01.json.gz`)).toBe(true);
    expect(files.has(`${BACKUP_BUCKET}/daily/notes.txt`)).toBe(true);

    const { file } = await createBackupFile(db, new Date());
    const body = JSON.parse(gunzipSync(file).toString());
    expect(body.tables.companies).toHaveLength(1);
    expect(body.tables.session).toBeUndefined();
    expect(body.tables.account).toBeUndefined();
  });

  it("prunes nothing recent", async () => {
    const { storage, files } = fakeStorage();
    files.set(`${BACKUP_BUCKET}/daily/2026-12-09.json.gz`, Buffer.from("x"));
    expect(await pruneBackups(storage, new Date("2026-12-10T00:00:00Z"))).toEqual([]);
  });

  it("restores into an empty database with the same rows, and refuses a database that has data", async () => {
    const { file } = await createBackupFile(db, new Date());
    await expect(restoreBackup(db, file)).rejects.toThrow(/already has rows/);

    const fresh = await createTestDb();
    try {
      const restored = await restoreBackup(fresh.db, file);
      expect(restored.rows).toBeGreaterThan(0);
      const [before] = await db.select().from(schema.companies);
      const [after] = await fresh.db.select().from(schema.companies);
      expect(after).toEqual(before);
      expect(after.createdAt).toBeInstanceOf(Date);
      const settings = await fresh.db.select().from(schema.orgSettings);
      expect(settings).toHaveLength(1);
    } finally {
      fresh.cleanup();
    }
  });
});
