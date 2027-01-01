/** Canonical keys from the existing department navigation. */
export const departmentKeys = ["sales", "crm", "finance", "marketing", "delivery", "admin"] as const;
export type DepartmentKey = (typeof departmentKeys)[number];
export const departmentLabels: Record<DepartmentKey, string> = {
  sales: "Sales", crm: "CRM", finance: "Finance", marketing: "Marketing", delivery: "Delivery", admin: "People & Admin",
};
export const isDepartmentKey = (value: unknown): value is DepartmentKey =>
  typeof value === "string" && (departmentKeys as readonly string[]).includes(value);
export const registryKinds = ["DOCUMENT", "PROJECT", "SOFTWARE"] as const;
export const registryVisibility = ["OWNER_ONLY", "DEPARTMENT", "COMPANY"] as const;
export const evidenceStatuses = ["VERIFIED", "REPORTED", "PROPOSAL", "PENDING_ACCESS", "UNKNOWN"] as const;
