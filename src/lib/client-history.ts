import type { DepartmentKey } from "./hq-types";

export type HistoryItem = {
  client: string;
  title: string;
  detail: string;
  label: string;
  href?: string;
  attention?: boolean;
};
type Ref = {
  title: string; department: string | null; source: string; summary: string;
  sourceUrl: string | null; kind: string; visibility: string; evidence: string;
};

export function accountKey(value: string) {
  const key = value.toLowerCase().replace(/\b(private|limited|pvt|ltd)\b/g, "").replace(/[^a-z0-9]/g, "");
  const equivalents: Record<string,string> = {
    spherechoproductions: "spherecho", voiceofartistcreativehouse: "voiceofartist",
    voa: "voiceofartist", payalfertiliser: "payalfertilizers", payalfertilizer: "payalfertilizers",
    payalfertilisers: "payalfertilizers",
  };
  return Object.hasOwn(equivalents, key) ? equivalents[key] : key;
}

export function clientOf(title: string) {
  return title.split(" · ")[0].trim();
}

// A public example can inform more than one team. Only use rows already scoped by listHq.
export function relevant(r: Ref, dept: string) {
  if (r.source !== "reshxffle.com" || r.visibility !== "COMPANY") return r.department === dept;
  if (dept === "delivery") return true;
  if (dept === "sales") return true;
  if (dept === "crm") return !/^(Stock FMCG|Lumos)$/i.test(r.title);
  if (dept === "marketing") return /identity|campaign|content|event|music|branding|releases|outdoor/i.test(r.summary);
  return false;
}

export function historyFrom(rows: Ref[], dept: DepartmentKey): HistoryItem[] {
  const items: HistoryItem[] = [];
  const notes = rows.filter(r => r.source === "client history" && relevant(r, dept));
  for (const r of notes) {
    items.push({client:clientOf(r.title), title:r.title.split(" · ").slice(1).join(" · ") || r.title,
      detail:r.summary, label:r.visibility === "OWNER_ONLY" ? "Admin review" : r.evidence === "VERIFIED" ? "Case notes" : "Reported",
      href:r.sourceUrl ?? undefined, attention:r.visibility === "OWNER_ONLY" || /discrepancy/i.test(r.title)});
  }
  for (const r of rows) {
    if (r.source !== "reshxffle.com" || !relevant(r, dept)) continue;
    items.push({client:clientOf(r.title), title:r.title, detail:r.summary.split(" Website https://")[0].replace(" Published portfolio entry. Acceptance status unconfirmed.", ""),
      label:"Published work", href:r.sourceUrl ?? undefined});
  }
  // Keep original source ACLs. Link only references that the server returned to this user.
  for (const r of rows) {
    if (!r.sourceUrl || ["client history","reshxffle.com"].includes(r.source)) continue;
    const subject = (r.title+" "+r.summary).toLowerCase();
    const client = /dial[ _-]*1975|spherecho/.test(subject) ? "Spherecho" :
      /voice of artist|^voa[ _]/.test(subject) ? "Voice of Artist" :
      /payal/.test(subject) ? "Payal Fertilizers" :
      /august projects|^august$/.test(subject) ? "August Projects" :
      /^(ensol|sahaj-agro-web(site)?)$/.test(r.title.toLowerCase()) ? "FOMO" :
      /^laxmisales$/i.test(r.title) ? "Laxmi Sales" : "";
    if (!client) continue;
    const category = /accounts|expense report|bill|invoice/.test(subject) ? "finance" :
      /headliner|operations|handover/.test(subject) ? "admin" :
      /technology|ip_guide|community_guide|website elements/.test(subject) ? "delivery" :
      r.source === "notion" && /^(payal|spherecho)/i.test(r.title) ? "crm" : r.department;
    if (category !== dept) continue;
    items.push({client,title:r.title,detail:r.summary,label:r.source+" · "+r.visibility.toLowerCase().replaceAll("_"," "),href:r.sourceUrl});
  }
  return items;
}

export function groupHistory(items: HistoryItem[], query: string) {
  const groups = new Map<string, HistoryItem[]>();
  const term = query.trim().toLowerCase();
  for (const item of items) {
    if (![item.client,item.label,item.title,item.detail].join(" ").toLowerCase().includes(term)) continue;
    const key = accountKey(item.client) || item.client;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a,b) =>
    Number(b.some(x => x.attention)) - Number(a.some(x => x.attention)) ||
    a[0].client.localeCompare(b[0].client));
}
