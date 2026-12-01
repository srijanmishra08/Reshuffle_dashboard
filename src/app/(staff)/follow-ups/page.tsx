import { DashboardShell } from "@/components/dashboard-shell";
import { FollowUpDesk } from "@/components/sales/follow-up-desk";

export default function FollowUpsPage() {
  return (
    <DashboardShell title="Follow-ups" subtitle="Who to contact next. Record what happened, set the next date, and email or WhatsApp the client.">
      <FollowUpDesk />
    </DashboardShell>
  );
}
