import { z } from "zod";
import { departmentKeys, evidenceStatuses, registryKinds, registryVisibility } from "@/lib/hq-types";

const cleanHttps = z.string().trim().max(2000).refine((raw) => {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password &&
      ![...url.searchParams.keys()].some((key) => /token|secret|password|api[_-]?key|signature|credential/i.test(key));
  } catch { return false; }
}, "Use an HTTPS reference URL without embedded credentials or access tokens");

export const hqRecordSchema = z.strictObject({
  externalId: z.string().trim().min(1).max(250),
  source: z.string().trim().min(1).max(100).transform((value) => value.toLowerCase()),
  kind: z.enum(registryKinds),
  title: z.string().trim().min(1).max(250),
  summary: z.string().trim().max(5000).default(""),
  sourceUrl: cleanHttps.nullish().transform((v) => v ?? null),
  department: z.enum(departmentKeys).nullish().transform((v) => v ?? null),
  visibility: z.enum(registryVisibility).default("OWNER_ONLY"),
  evidence: z.enum(evidenceStatuses).default("UNKNOWN"),
}).superRefine((record, ctx) => {
  if (record.visibility === "DEPARTMENT" && !record.department) {
    ctx.addIssue({ code: "custom", message: "Department visibility requires an assigned department", path: ["department"] });
  }
  if (record.visibility === "COMPANY" && ["finance", "admin", "crm"].includes(record.department ?? "")) {
    ctx.addIssue({ code: "custom", message: "Finance, people and client records cannot be company-shared; use owner-only or department access", path: ["visibility"] });
  }
});
export const hqImportSchema = z.strictObject({
  dryRun: z.boolean().default(true),
  records: z.array(hqRecordSchema).min(1).max(1000),
});
export type HQRecordInput = z.output<typeof hqRecordSchema>;

/** Unlike an import, a deliberate per-record ACL change is permitted after checking the source audience. */
export const hqVisibilitySchema = z.strictObject({
  department: z.enum(departmentKeys).nullable(),
  visibility: z.enum(registryVisibility),
  confirmed: z.literal(true),
});
