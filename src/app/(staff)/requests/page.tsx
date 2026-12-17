import { DashboardShell } from "@/components/dashboard-shell";
import { RequestsDesk } from "@/components/requests/requests-desk";

export const metadata = { title: "Client requests" };

export default async function RequestsPage({ searchParams }: { searchParams: Promise<{ open?: string | string[] }> }) {
  const { open } = await searchParams;
  return (
    <DashboardShell
      title="Client requests"
      subtitle="Bugs, changes, new features and maintenance that clients send from their portal as text or voice notes. The AI reads Hindi, English and Hinglish; the team assigns, fixes and resolves, and the client is told."
    >
      <RequestsDesk initialOpen={typeof open === "string" ? open : undefined} />
    </DashboardShell>
  );
}
