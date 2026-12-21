import Link from "next/link";
import { PortalShell } from "@/components/portal/portal-shell";
import { SupportDesk } from "@/components/portal/support-desk";
import { Card, Empty } from "@/components/portal/ui";
import { getDb } from "@/server/db/client";
import { requirePortalUser } from "@/server/portal-guard";
import { listClientTickets } from "@/server/services/support";

export const dynamic = "force-dynamic";
export const metadata = { title: "Support", robots: { index: false, follow: false } };

export default async function ClientSupportPage() {
  const user = await requirePortalUser("CLIENT");
  const result = await listClientTickets(getDb(), user);
  return (
    <PortalShell
      area="Client portal"
      userName={user.name}
      previewing={user.previewing}
      readOnlyPreview={user.previewReadOnly}
      title="Support"
      subtitle="Report a problem or ask for a change. Write or speak in English, Hindi or Hinglish."
    >
      <p className="text-sm">
        <Link href="/portal" className="text-sky-700 hover:underline">Back to your projects</Link>
      </p>
      {result.ok ? (
        <SupportDesk tickets={result.data.tickets} projects={result.data.projects} readOnly={user.previewReadOnly} />
      ) : (
        <Card title="Your account is not set up yet">
          <Empty>{result.error}</Empty>
        </Card>
      )}
    </PortalShell>
  );
}
