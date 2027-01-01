import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { type Db, schema } from "@/server/db/client";
import { grantAccess, revokeAccess } from "@/server/services/access";
import { importHq, listHq, reclassifyHq } from "@/server/services/hq";
import { resolveSessionUser, type AuthedUser } from "@/server/session-user";
import { homeFor, HQ_ACCESS, STAFF } from "@/server/roles";

const actor = (role: AuthedUser["role"], orgId = "hq-test", department?: AuthedUser["department"]): AuthedUser => ({
  id: role.toLowerCase(), email: role.toLowerCase()+"@example.test", name: role, role, orgId,
  links: { companyId: null, freelancerId: null, agencyId: null }, ...(department ? { department } : {}),
});
const admin = actor("ADMIN");
const examples = [
  { externalId: "d1", source: "Drive", kind: "DOCUMENT", title: "Private owner file" },
  { externalId: "d2", source: "Notion", kind: "DOCUMENT", title: "Finance reference", visibility: "DEPARTMENT", department: "finance" },
  { externalId: "p1", source: "Portfolio", kind: "PROJECT", title: "Public example", visibility: "COMPANY", evidence: "REPORTED", sourceUrl: "https://example.test/work" },
  { externalId: "s1", source: "GitHub", kind: "SOFTWARE", title: "Scoped engineering", visibility: "DEPARTMENT", department: "delivery" },
];
let db: Db; let cleanup: () => void;
beforeAll(async () => { ({ db, cleanup } = await createTestDb()); });
afterAll(() => cleanup());
function must<T>(res: { ok: true; data: T } | { ok: false; error: string }): T { if (!res.ok) throw new Error(res.error); return res.data; }

describe("HQ secure registry", () => {
  it("defaults to preview, and commited repeat is a no-op", async () => {
    const preview = must(await importHq(db, admin, { records: examples }));
    expect(preview).toMatchObject({ dryRun: true, newRecords: 4, inserted: 0 });
    expect(must(await listHq(db, admin))).toEqual([]);
    expect(must(await importHq(db, admin, { dryRun: false, records: examples })).inserted).toBe(4);
    expect(must(await importHq(db, admin, { dryRun: false, records: examples }))).toMatchObject({ inserted: 0, unchanged: 4 });
  });
  it("scopes the server queries to authorized departments and one org", async () => {
    const titles = async (user: AuthedUser) => must(await listHq(db, user)).map((r) => r.title).sort();
    expect(await titles(admin)).toEqual(["Finance reference", "Private owner file", "Public example", "Scoped engineering"]);
    expect(await titles(actor("DEPARTMENT", "hq-test", "finance"))).toEqual(["Finance reference", "Public example"]);
    expect(await titles(actor("DEPARTMENT", "hq-test", "delivery"))).toEqual(["Public example", "Scoped engineering"]);
    expect(await titles(actor("MEMBER"))).toEqual(["Public example"]);
    expect(await titles(actor("MANAGER"))).toEqual(["Public example"]);
    expect(await titles(actor("DEPARTMENT", "other-org", "finance"))).toEqual([]);
    expect((await listHq(db, actor("DEPARTMENT"))).ok).toBe(false);
    for (const role of ["CLIENT", "SALES", "FREELANCER", "AGENCY"] as const) expect((await listHq(db, actor(role))).ok).toBe(false);
    const financeRows = must(await listHq(db, actor("DEPARTMENT", "hq-test", "finance")));
    expect(JSON.stringify(financeRows)).not.toContain("Private owner file");
    expect(JSON.stringify(financeRows)).not.toContain("Scoped engineering");
  });
  it("rejects visibility changes, duplicate IDs, invalid URLs, and non-admin imports", async () => {
    const newRecord = { ...examples[0], externalId: "new-record" };
    const broadened = { ...examples[0], visibility: "COMPANY" };
    expect(must(await importHq(db, admin, { records: [broadened] })).conflicts).toHaveLength(1);
    expect((await importHq(db, admin, { dryRun: false, records: [broadened, newRecord] })).ok).toBe(false);
    expect(must(await listHq(db, admin))).toHaveLength(4);
    expect((await importHq(db, admin, { records: [newRecord, newRecord] })).ok).toBe(false);
    for (const sourceUrl of ["javascript:alert(1)", "https://user:pass@example.test/file", "https://example.test/file?access_token=abc"]) {
      expect((await importHq(db, admin, { records: [{ ...newRecord, sourceUrl }] })).ok).toBe(false);
    }
    expect((await importHq(db, admin, { records: [{ ...newRecord, visibility: "DEPARTMENT" }] })).ok).toBe(false);
    expect((await importHq(db, admin, { records: [{ ...newRecord, department: "finance", visibility: "COMPANY" }] })).ok).toBe(false);
    for (const role of ["DEPARTMENT", "MANAGER", "MEMBER", "SALES", "CLIENT"] as const) expect((await importHq(db, actor(role), { records: examples })).ok).toBe(false);
    expect((await importHq(db, { ...admin, previewing: true }, { records: examples })).ok).toBe(false);
  });
  it("enables explicit reviewed reclassification only, blocking non-admin and cross-org access", async () => {
    const owner = must(await listHq(db, admin)).find((r) => r.title === "Private owner file")!;
    const acl = { visibility: "DEPARTMENT", department: "delivery", confirmed: true };
    expect((await reclassifyHq(db, actor("DEPARTMENT", "hq-test", "delivery"), owner.id, acl)).ok).toBe(false);
    expect((await reclassifyHq(db, { ...admin, previewing: true }, owner.id, acl)).ok).toBe(false);
    expect((await reclassifyHq(db, actor("ADMIN", "another-org"), owner.id, acl)).ok).toBe(false);
    expect((await reclassifyHq(db, admin, owner.id, { ...acl, confirmed: false })).ok).toBe(false);
    expect(must(await reclassifyHq(db, admin, owner.id, acl)).changed).toBe(true);
    expect(must(await listHq(db, actor("DEPARTMENT", "hq-test", "delivery"))).map((r) => r.title)).toContain("Private owner file");
    expect(must(await listHq(db, actor("DEPARTMENT", "hq-test", "finance"))).map((r) => r.title)).not.toContain("Private owner file");
    expect(must(await reclassifyHq(db, admin, owner.id, acl)).changed).toBe(false);
    const finance = must(await listHq(db, admin)).find((r) => r.title === "Finance reference")!;
    expect((await reclassifyHq(db, admin, finance.id, { department: null, visibility: "COMPANY", confirmed: true })).ok).toBe(false);
    expect((await reclassifyHq(db, admin, finance.id, { department: "delivery", visibility: "OWNER_ONLY", confirmed: true })).ok).toBe(false);
    expect(must(await listHq(db, admin)).find((r) => r.id === owner.id)).toMatchObject({ source: owner.source, externalId: owner.externalId, title: owner.title, summary: owner.summary });
    expect((await reclassifyHq(db, admin, owner.id, { department: null, visibility: "OWNER_ONLY", confirmed: true })).ok).toBe(true);
    expect(must(await listHq(db, actor("DEPARTMENT", "hq-test", "delivery"))).map((r) => r.title)).not.toContain("Private owner file");
    expect(await db.select().from(schema.activityLogs).where(and(eq(schema.activityLogs.entityId, owner.id), eq(schema.activityLogs.action, "hq.access_changed")))).toHaveLength(2);
  });
  it("individual Google allowlist grants take effect immediately, only for HQ", async () => {
    const ctx = { orgId: "hq-test", userId: admin.id };
    const email = "finance@example.test";
    expect((await grantAccess(db, ctx, admin.email, { email, role: "DEPARTMENT" })).ok).toBe(false);
    expect((await grantAccess(db, ctx, admin.email, { email, role: "MEMBER", department: "finance" })).ok).toBe(false);
    must(await grantAccess(db, ctx, admin.email, { email, role: "DEPARTMENT", department: "finance" }));
    const raw = { id: "synthetic-id", email, name: "Department member", role: "MEMBER", orgId: "default", active: true };
    expect(await resolveSessionUser(db, raw)).toMatchObject({ role: "DEPARTMENT", department: "finance", orgId: "hq-test" });
    const scoped = (await resolveSessionUser(db, raw))!;
    expect(HQ_ACCESS).toContain(scoped.role);
    expect(STAFF).not.toContain(scoped.role);
    expect(homeFor(scoped.role)).toBe("/hq");
    must(await grantAccess(db, ctx, admin.email, { email, role: "DEPARTMENT", department: "delivery" }));
    expect(await resolveSessionUser(db, raw)).toMatchObject({ role: "DEPARTMENT", department: "delivery" });
    must(await revokeAccess(db, ctx, admin.email, { email }));
    expect(await resolveSessionUser(db, raw)).toBeNull();
    await db.insert(schema.allowedEmails).values({ email, role: "DEPARTMENT", orgId: "hq-test" });
    expect(await resolveSessionUser(db, raw)).toBeNull();
  });
});
