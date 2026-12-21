import { DashboardShell } from "@/components/dashboard-shell";
import { TicketsWorkspace } from "@/components/support/tickets-workspace";

export default function SupportPage() {
  return (
    <DashboardShell
      title="Client requests"
      subtitle="Bugs, changes, new features and maintenance that clients send from their portal by text or voice. Assign, fix, resolve: the client sees each update."
    >
      <TicketsWorkspace />
    </DashboardShell>
  );
}
