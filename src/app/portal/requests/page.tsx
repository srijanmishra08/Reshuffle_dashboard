import Link from "next/link";
import { PortalShell } from "@/components/portal/portal-shell";
import { RequestComposer } from "@/components/portal/request-composer";
import { RequestList } from "@/components/portal/request-list";
import { Card, Empty } from "@/components/portal/ui";
import { getDb } from "@/server/db/client";
import { requirePortalUser } from "@/server/portal-guard";
import { listClientRequests } from "@/server/services/client-requests";
import { getClientHome } from "@/server/services/portal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your requests", robots: { index: false, follow: false } };

export default async function ClientRequestsPage() {
  const user = await requirePortalUser("CLIENT");
  const db = getDb();
  const [home, list] = await Promise.all([getClientHome(db, user), listClientRequests(db, user)]);
  const shell = { area: "Client portal", userName: user.name, previewing: user.previewing, readOnlyPreview: user.previewReadOnly };

  if (!home.ok || !list.ok) {
    return (
      <PortalShell {...shell} title="Your requests">
        <Card title="Your account is not set up yet">
          <Empty>{home.ok ? "" : home.error}</Empty>
        </Card>
      </PortalShell>
    );
  }

  const open = list.data.filter((r) => r.open);
  const done = list.data.filter((r) => !r.open);
  return (
    <PortalShell {...shell} title="Your requests" subtitle="Tell us about a problem, a change or something new. Type it or send a voice note.">
      <p className="text-sm">
        <Link href="/portal" className="text-sky-700 hover:underline">← Back to your portal</Link>
      </p>
      <Card title="Send a message">
        <RequestComposer projects={home.data.projects.map((p) => ({ id: p.id, name: p.name }))} readOnly={user.previewReadOnly} />
      </Card>
      <Card title="Open" note={open.length ? `${open.length} with the team` : undefined}>
        <RequestList requests={open} empty="Nothing open. Anything you send appears here with its progress." />
      </Card>
      {done.length > 0 ? (
        <Card title="Done">
          <RequestList requests={done} />
        </Card>
      ) : null}
    </PortalShell>
  );
}
