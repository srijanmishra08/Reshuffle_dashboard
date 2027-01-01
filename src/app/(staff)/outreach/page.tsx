import { DashboardShell } from "@/components/dashboard-shell";
import { OutreachBoard } from "@/components/sales/outreach-board";
import { LegacyImport } from "@/components/projects/legacy-import";
import { TeamOnly } from "@/components/viewer";

export default function OutreachPage() {
  return (
    <DashboardShell title="Stage board" subtitle="Every lead and where it stands. Follow up, email and move leads along here; record new ones on Record sales.">
      <div className="space-y-6">
        <OutreachBoard />
        <TeamOnly>
          <LegacyImport kind="outreach" />
        </TeamOnly>
      </div>
    </DashboardShell>
  );
}
