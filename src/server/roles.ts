export const roleValues = ["ADMIN", "MANAGER", "MEMBER", "SALES", "DEPARTMENT", "FREELANCER", "CLIENT", "AGENCY"] as const;
export type Role = (typeof roleValues)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (roleValues as readonly string[]).includes(value);
}

/** Internal team. Freelancers, clients and partner agencies are outside it and use their own portals. */
export const STAFF: readonly Role[] = ["ADMIN", "MANAGER", "MEMBER"];
export const HQ_ACCESS: readonly Role[] = [...STAFF, "DEPARTMENT"];
export const MANAGERS: readonly Role[] = ["ADMIN", "MANAGER"];
export const ADMIN_ONLY: readonly Role[] = ["ADMIN"];

/**
 * Sales staff are team members with a locked-down login: four sections, their own leads only. SALES is deliberately NOT
 * in `STAFF`, so every route guarded by `requireStaff` refuses it. Only the routes a salesperson needs use `SALES_ACCESS`.
 */
export const SALES_ACCESS: readonly Role[] = [...STAFF, "SALES"];
/** Everyone who can own a lead. */
export const OWNER_ROLES: readonly Role[] = SALES_ACCESS;

/** True for roles that see and change only the leads they own. */
export function isOwnOnly(role: Role): boolean {
  return role === "SALES";
}

export function roleAllowed(role: Role, allowed: readonly Role[]): boolean {
  return allowed.includes(role);
}

/** Outside people. Each has one portal and sees only the records linked to their sign-in. */
export const PORTAL_ROLES: readonly Role[] = ["CLIENT", "AGENCY", "FREELANCER"];

/** What a sign-in is linked to. Clients link to a company, freelancers to a freelancer, partner agencies to an agency. */
export const LINK_FOR_ROLE = { CLIENT: "companyId", FREELANCER: "freelancerId", AGENCY: "agencyId" } as const;

/** Where a person lands after signing in. */
export function homeFor(role: Role): string {
  switch (role) {
    case "CLIENT":
      return "/portal";
    case "FREELANCER":
      return "/me";
    case "AGENCY":
      return "/agency";
    case "SALES":
      return "/sales";
    case "DEPARTMENT":
      return "/hq";
    default:
      return "/";
  }
}
