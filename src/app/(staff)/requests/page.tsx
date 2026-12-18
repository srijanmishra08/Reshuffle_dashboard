import { DashboardShell } from "@/components/dashboard-shell";
import { RequestInbox } from "@/components/requests/request-inbox";

export default function ClientRequestsPage() {
  return (
    <DashboardShell
      title="Client requests"
      subtitle="Bugs, changes, new features and maintenance that clients send from their portal by text or voice, filed by AI triage. Assign, fix, resolve: the client is told."
    >
      <RequestInbox />
    </DashboardShell>
  );
}
