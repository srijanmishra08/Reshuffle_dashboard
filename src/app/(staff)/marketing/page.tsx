import { DepartmentHistory } from "@/components/department-history";
import { DashboardShell } from "@/components/dashboard-shell";
import { MarketingWorkspace } from "@/components/marketing/marketing-workspace";

export default function MarketingPage() {
  return (
    <DashboardShell title="Marketing" subtitle="Content calendar, board and social accounts.">
      <DepartmentHistory dept="marketing" compact />
      <MarketingWorkspace />
    </DashboardShell>
  );
}
