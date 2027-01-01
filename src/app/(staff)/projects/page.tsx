import { DepartmentHistory } from "@/components/department-history";
import Link from "next/link";
import { DashboardShell } from "@/components/dashboard-shell";
import { LegacyImport } from "@/components/projects/legacy-import";
import { ProjectProgress } from "@/components/projects/project-progress";

export default function ProjectsPage() {
  return (
    <DashboardShell title="Projects" subtitle="Progress of every client project. Open one for its task board, team and billing.">
      <DepartmentHistory dept="delivery" compact />
      <Link className="mb-4 inline-block text-sm font-semibold text-teal-800 underline" href="/company?source=Portfolio">Browse published work →</Link>
      <div className="space-y-8">
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase text-slate-500">All projects and their progress</h2>
          <ProjectProgress />
        </section>
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase text-slate-500">Old task board</h2>
          <LegacyImport kind="tasks" />
        </section>
      </div>
    </DashboardShell>
  );
}
