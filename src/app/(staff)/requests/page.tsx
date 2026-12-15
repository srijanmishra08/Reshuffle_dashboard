import { DashboardShell } from "@/components/dashboard-shell";
import { RequestDesk } from "@/components/requests/request-desk";

export default async function RequestsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const open = typeof params.open === "string" ? params.open : "";
  return (
    <DashboardShell
      title="Client requests"
      subtitle="Bugs, changes and new features clients send from their portal as text or voice notes. AI sorts them; you assign, work and resolve them, and the client sees every update."
    >
      <RequestDesk initialOpen={open} />
    </DashboardShell>
  );
}
