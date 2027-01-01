import { index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { newId } from "@/lib/ids";
import { ts } from "./_cols";

/** Reference catalogue—not an access bypass or a replacement for the original sources' ACLs. */
export const hqRecords = pgTable("hq_records", {
  id: text("id").primaryKey().$defaultFn(newId),
  orgId: text("org_id").notNull().default("default"),
  externalId: text("external_id").notNull(),
  source: text("source").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  sourceUrl: text("source_url"),
  department: text("department"),
  visibility: text("visibility").notNull().default("OWNER_ONLY"),
  evidence: text("evidence").notNull().default("UNKNOWN"),
  createdBy: text("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("uq_hq_org_source_id").on(t.orgId, t.source, t.externalId),
  index("idx_hq_org_visibility_department").on(t.orgId, t.visibility, t.department),
  index("idx_hq_org_kind").on(t.orgId, t.kind),
]).enableRLS();
