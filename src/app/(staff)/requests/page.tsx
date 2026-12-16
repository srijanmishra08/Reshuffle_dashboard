import { DashboardShell } from "@/components/dashboard-shell";
import { RequestsWorkspace } from "@/components/requests/requests-workspace";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ClientRequestsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const open = Array.isArray(params.open) ? params.open[0] : params.open;
  return (
    <DashboardShell
      title="Client requests"
      subtitle="Bugs, changes, new features and maintenance that clients send from their portal by text or voice note. Check the AI's reading, put it on a task board, and resolve it; the client sees each step."
    >
      <RequestsWorkspace openId={open || undefined} />
    </DashboardShell>
  );
}
