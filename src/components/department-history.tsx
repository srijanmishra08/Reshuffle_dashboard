import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getSessionUser } from "@/server/authz";
import { STAFF, MANAGERS } from "@/server/roles";
import { getDb, schema } from "@/server/db/client";
import { listHq } from "@/server/services/hq";
import { isDepartmentKey } from "@/lib/hq-types";
import { accountKey, historyFrom, type HistoryItem } from "@/lib/client-history";
import { ClientHistory } from "./client-history";

const money = new Intl.NumberFormat("en-IN", {style:"currency",currency:"INR"});
const {companies, invoices, deliveryProjects, deals, interactions} = schema;

export async function DepartmentHistory({dept,compact,companyId}: {dept:string;compact?:boolean;companyId?:string}) {
  const user = await getSessionUser();
  if (!user || !STAFF.includes(user.role) || !isDepartmentKey(dept)) return null;
  if (dept === "finance" && !MANAGERS.includes(user.role)) return null;
  const db = getDb();
  const org = user.orgId;
  const result = await listHq(db,user);
  if (!result.ok) return null;
  const archive = historyFrom(result.data, dept);
  const live: HistoryItem[] = [];
  if (dept === "finance") {
    const rows = await db.select({id:invoices.id,name:companies.name,number:invoices.number,
      status:invoices.status,total:invoices.totalPaise,paid:invoices.paidPaise,due:invoices.dueDate,overdue:invoices.overdueAt})
      .from(invoices).innerJoin(companies,eq(companies.id,invoices.companyId))
      .where(and(eq(companies.orgId,org),eq(invoices.orgId,org),inArray(invoices.status,["ISSUED","PARTIALLY_PAID","PAID"])))
      .orderBy(desc(invoices.issueDate)).limit(200);
    for (const row of rows) live.push({client:row.name,title:row.number ?? "Invoice",label:row.status.replaceAll("_"," "),
      detail:[money.format(row.total/100)+" invoiced",money.format((row.total-row.paid)/100)+" balance",row.due && "Due "+row.due].filter(Boolean).join(" · "),
      attention:Boolean(row.overdue) && row.paid<row.total,href:"/invoices/"+row.id});
  }
  if (dept === "sales") {
    const rows = await db.select({id:deals.id,name:companies.name,title:deals.title,stage:deals.stage,next:deals.nextFollowUp})
      .from(deals).innerJoin(companies,eq(companies.id,deals.companyId))
      .where(and(eq(deals.orgId,org),eq(companies.orgId,org),isNull(companies.archivedAt)))
      .orderBy(desc(deals.updatedAt)).limit(100);
    for (const row of rows) live.push({client:row.name,title:row.title,label:row.stage,detail:row.next ? "Follow up "+row.next : "",href:"/sales/"+row.id});
  }
  if (dept === "crm") {
    const rows = await db.select({id:companies.id,name:companies.name,status:companies.lifecycle})
      .from(companies).where(and(eq(companies.orgId,org),isNull(companies.archivedAt),companyId ? eq(companies.id,companyId):undefined));
    if (companyId && !rows.length) return null;
    const names = new Map(rows.map(r=>[r.id,r.name]));
    for (const row of rows) live.push({client:row.name,title:row.name,label:"CRM · "+row.status,detail:"",href:"/crm/"+row.id});
    const touches = await db.select({company:interactions.companyId,type:interactions.type,next:interactions.nextAction,at:interactions.at,
      done:interactions.nextActionDoneAt}).from(interactions).where(and(eq(interactions.orgId,org),companyId ? eq(interactions.companyId,companyId):undefined))
      .orderBy(desc(interactions.at)).limit(100);
    for (const row of touches) {
      const client = names.get(row.company);
      if (client) live.push({client,title:row.type+" · "+row.at.toISOString().slice(0,10),label:"Timeline",
        detail:row.next && !row.done ? "Next action · "+row.next : "",href:"/crm/"+row.company});
    }
    if (companyId) {
      const related = (["sales","crm","delivery","marketing","admin","finance"] as const).flatMap(key =>
        key === "finance" && !MANAGERS.includes(user.role) ? [] :
        historyFrom(result.data,key).filter(r=>accountKey(r.client)===accountKey(rows[0].name) &&
          (key==="crm" || r.label!=="Published work")).map(r=>({...r,label:key.toUpperCase()+" · "+r.label})));
      return <ClientHistory items={related} dept={dept} compact={compact}/>;
    }
  }
  if (dept === "delivery" || dept === "crm") {
    const rows = await db.select({id:deliveryProjects.id,name:companies.name,title:deliveryProjects.name,
      status:deliveryProjects.status,due:deliveryProjects.dueDate}).from(deliveryProjects)
      .innerJoin(companies,eq(companies.id,deliveryProjects.companyId))
      .where(and(eq(deliveryProjects.orgId,org),eq(companies.orgId,org)))
      .orderBy(desc(deliveryProjects.updatedAt)).limit(200);
    for (const row of rows) live.push({client:row.name,title:row.title,label:"Project · "+row.status,
      detail:row.due ? "Due "+row.due : "",href:"/projects/"+row.id});
  }
  return <ClientHistory items={[...live,...archive]} dept={dept} compact={compact}/>;
}
