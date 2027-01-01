export const departments = ["Sales", "Marketing", "Engineering", "Delivery", "Finance"];
export type Resource = { title: string; detail: string; department: string; source: string; url: string; site?: string; caseStudy?: boolean };

const hosts: Record<string, string[]> = {
  Drive: ["drive.google.com", "docs.google.com"],
  Library: ["chatgpt.com"],
  GitHub: ["github.com"],
  Notion: ["app.notion.com"],
};

export function validateDirectory(input: unknown): Resource[] {
  if (!Array.isArray(input)) throw Error("Invalid directory");
  const seen = new Set<string>();
  return input.map(({ source, title, detail, department, url }) => {
    const link = new URL(url);
    if (link.protocol !== "https:" || !Object.hasOwn(hosts, source) || !hosts[source].includes(link.hostname)
      || ![...departments, "Leadership"].includes(department) || typeof title !== "string" || !title.trim()
      || typeof detail !== "string" || seen.has(url)) throw Error("Invalid or duplicate company resource");
    seen.add(url);
    return { source, title, detail, department, url };
  });
}

export function visibleResources(rows: Resource[], role: string, department: string) {
  if (role === "ADMIN") return rows;
  if (!["MANAGER", "MEMBER"].includes(role) || !departments.includes(department)) return [];
  if (department === "Finance" && role !== "MANAGER") return [];
  return rows.filter(row => row.department === department && row.source !== "Library");
}
