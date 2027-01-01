import Link from "next/link";
import { DashboardShell } from "@/components/dashboard-shell";
import { DocsWorkspace } from "@/components/docs/docs-workspace";

export default function DocsPage() {
  return (
    <DashboardShell title="Docs" subtitle="SOPs, playbooks, decision logs and notes.">
      <Link className="mb-4 inline-block text-sm font-semibold text-teal-800 underline" href="/company?source=Drive">Browse company sources →</Link>
      <DocsWorkspace />
    </DashboardShell>
  );
}
