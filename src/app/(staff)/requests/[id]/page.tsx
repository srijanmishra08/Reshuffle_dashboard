import { DashboardShell } from "@/components/dashboard-shell";
import { RequestDetail } from "@/components/requests/request-detail";

export default async function ClientRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <DashboardShell title="Client request" subtitle="What the client asked for, the AI triage, who is on it and the conversation.">
      <RequestDetail id={id} />
    </DashboardShell>
  );
}
