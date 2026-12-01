import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/authz";
import { ViewerProvider } from "@/components/viewer";
import { homeFor, isOwnOnly, roleAllowed, SALES_ACCESS } from "@/server/roles";

/**
 * Everything in the team dashboard is for staff. Clients, partner agencies and freelancers who open
 * one of these addresses are sent to their own portal. Salespeople see only their four sections. The API checks the role again on every request.
 */
export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (!roleAllowed(user.role, SALES_ACCESS)) redirect(homeFor(user.role));
  return <ViewerProvider salesOnly={isOwnOnly(user.role)}>{children}</ViewerProvider>;
}
