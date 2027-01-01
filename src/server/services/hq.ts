import { and, asc, eq, inArray, or } from "drizzle-orm";
import { isDepartmentKey } from "@/lib/hq-types";
import { newId } from "@/lib/ids";
import { hqImportSchema, hqVisibilitySchema, hqRecordSchema, type HQRecordInput } from "@/lib/schemas/hq";
import { schema, type Db } from "@/server/db/client";
import { fail, ok } from "@/server/lib/result";
import { HQ_ACCESS } from "@/server/roles";
import type { AuthedUser } from "@/server/session-user";
import { logActivity } from "@/server/services/activity";

const records = schema.hqRecords;
const recordKey = (record: Pick<HQRecordInput, "source" | "externalId">) => JSON.stringify([record.source, record.externalId]);

/** Return only rows authorized for the current session. Never send private rows to browsers for filtering. */
export async function listHq(db: Db, user: AuthedUser) {
  if (!HQ_ACCESS.includes(user.role)) return fail("FORBIDDEN", "Company HQ access required");
  if (user.role === "DEPARTMENT" && !isDepartmentKey(user.department)) return fail("FORBIDDEN", "Department assignment required");
  const visibility = user.role === "ADMIN" ? undefined
    : user.role === "DEPARTMENT" && user.department
      ? or(eq(records.visibility, "COMPANY"), and(eq(records.visibility, "DEPARTMENT"), eq(records.department, user.department)))
      : eq(records.visibility, "COMPANY");
  const rows = await db.select({
    id: records.id, externalId: records.externalId, source: records.source, kind: records.kind, title: records.title,
    summary: records.summary, sourceUrl: records.sourceUrl, department: records.department, visibility: records.visibility,
    evidence: records.evidence, createdAt: records.createdAt,
  }).from(records).where(and(eq(records.orgId, user.orgId), visibility)).orderBy(asc(records.kind), asc(records.title));
  return ok(rows);
}

function sameRecord(existing: typeof records.$inferSelect, incoming: HQRecordInput) {
  return (Object.keys(incoming) as (keyof HQRecordInput)[]).every((key) => existing[key] === incoming[key]);
}

class ConcurrentImport extends Error {}

/** Insert-only import. Changing a record's content/visibility is never silently accepted on re-import. */
export async function importHq(db: Db, user: AuthedUser, raw: unknown) {
  if (user.role !== "ADMIN" || user.previewing || user.previewReadOnly) return fail("FORBIDDEN", "Only a real admin may import records");
  const parsed = hqImportSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid HQ import", parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
  const { dryRun, records: inputs } = parsed.data;
  const incoming = new Map<string, HQRecordInput>();
  for (const input of inputs) {
    const key = recordKey(input);
    if (incoming.has(key)) return fail("VALIDATION", "Duplicate source and externalId within import");
    incoming.set(key, input);
  }

  // A conflict aborts the entire commit. Any concurrent insert also rolls back the batch.
  try {
    const result = await db.transaction(async (tx) => {
      const matching = await tx.select().from(records).where(and(
        eq(records.orgId, user.orgId), inArray(records.source, [...new Set(inputs.map((r) => r.source))]),
        inArray(records.externalId, [...new Set(inputs.map((r) => r.externalId))]),
      ));
      const old = new Map(matching.map((r) => [recordKey(r), r]));
      const conflict: { source: string; externalId: string }[] = [];
      const added: HQRecordInput[] = [];
      let unchanged = 0;
      for (const [key, input] of incoming) {
        const existing = old.get(key);
        if (!existing) added.push(input);
        else if (sameRecord(existing, input)) unchanged++;
        else conflict.push({ source: input.source, externalId: input.externalId });
      }
      if (conflict.length && !dryRun) return fail("CONFLICT", "Existing records differ; no changes applied. Review conflicting source IDs.", conflict);
      const preview = { dryRun, requested: inputs.length, newRecords: added.length, unchanged, conflicts: conflict, inserted: 0 };
      if (dryRun || !added.length) return ok(preview);
      // PostgreSQL parameter count stays below the limit (up to 1,000 records, <= 12 fields per row).
      const inserted = await tx.insert(records).values(added.map((r) => ({ ...r, orgId: user.orgId, createdBy: user.id })))
        .onConflictDoNothing({ target: [records.orgId, records.source, records.externalId] }).returning({ id: records.id });
      if (inserted.length !== added.length) throw new ConcurrentImport();
      return ok({ ...preview, inserted: inserted.length });
    });
    if (result.ok && !dryRun && result.data.inserted) {
      await logActivity({ actorId: user.id, action: "hq.imported", module: "hq", entityType: "registry", entityId: "import",
        metadata: { inserted: result.data.inserted, unchanged: result.data.unchanged } }, db);
    }
    return result;
  } catch (error) {
    if (error instanceof ConcurrentImport) return fail("CONFLICT", "Another import ran concurrently. No changes applied; preview again.");
    throw error;
  }
}

/** Explicit ACL adjustment. Never changes source ID, evidence, title, summary or URL. */
export async function reclassifyHq(db: Db, user: AuthedUser, recordId: string, raw: unknown) {
  if (user.role !== "ADMIN" || user.previewing || user.previewReadOnly) return fail("FORBIDDEN", "Only a real admin may change access");
  const parsed = hqVisibilitySchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Select visibility, department and confirm source audience");
  const { department, visibility } = parsed.data;
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(records)
      .where(and(eq(records.id, recordId), eq(records.orgId, user.orgId))).for("update");
    if (!existing) return fail("NOT_FOUND", "Record not found");
    // Use the exact import schema for access restrictions and preserve original classification's sensitivity context.
    const valid = hqRecordSchema.safeParse({
      externalId: existing.externalId, source: existing.source, kind: existing.kind, title: existing.title,
      summary: existing.summary, sourceUrl: existing.sourceUrl, department, visibility, evidence: existing.evidence,
    });
    if (!valid.success) return fail("VALIDATION", valid.error.issues[0]?.message ?? "Invalid classification");
    // A known finance, CRM or people/admin record cannot be relabelled as another department to bypass company-wide restrictions.
    if (["finance", "admin", "crm"].includes(existing.department ?? "") &&
        (visibility === "COMPANY" || department !== existing.department)) {
      return fail("VALIDATION", "Finance, people and client records cannot be re-assigned or company-shared");
    }
    if (existing.department === department && existing.visibility === visibility) {
      return ok({ recordId, department, visibility, changed: false });
    }
    await tx.update(records).set({ department, visibility }).where(and(eq(records.id, recordId), eq(records.orgId, user.orgId)));
    // Audit and ACL change are one transaction; a logging failure cannot leave an unaudited grant.
    await tx.insert(schema.activityLogs).values({
      id: newId(), actorId: user.id, action: "hq.access_changed", module: "hq", entityType: "registry", entityId: recordId,
      metadata: { department, visibility, priorDepartment: existing.department, priorVisibility: existing.visibility },
    });
    return ok({ recordId, department, visibility, changed: true });
  });
}
