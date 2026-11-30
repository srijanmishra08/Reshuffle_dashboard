import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import type { DealStage } from "@/server/models/deals";
import { cleanRelation, emptyReport, normaliseHeader, pick, slug, toRecords, type KindReport } from "./notion";

/**
 * Notion import, parts 2 to 6: sales leads (Sales > Reference Client), April Goals,
 * Finance tracker > Transactions and Events > Event management.
 *
 * Column aliases come from the real Notion databases (headers are normalised to lowercase
 * letters and digits, so "Lead Name " becomes `leadname`). Idempotency:
 * - leads: `deals.external_id`; a lead that was already imported is left alone, so stages moved
 *   in the dashboard are never pulled back by a second run.
 * - goals: same month and title (case-insensitive) is updated.
 * - transactions: ledger `source_type = IMPORT` with a stable `source_id` (unique index).
 * - events: same name and date is updated.
 * Never logs names, amounts or contact details; warnings carry row numbers only.
 */

export type ExtraKind = "leads" | "goals" | "transactions" | "events";
export type ExtraInput = Partial<Record<ExtraKind, string>>;
export type ExtraReport = Record<ExtraKind, KindReport>;

/** Reference Client "Status" -> deal stage. Edit here if the Notion labels change. */
export const leadStatusToStage: Record<string, DealStage> = {
  lead: "LEAD",
  firstcall: "CONTACTED",
  meetingset: "CONTACTED",
  followup: "CONTACTED",
  proposalsent: "PROPOSAL_SENT",
  negotiation: "NEGOTIATION",
  client: "WON",
  won: "WON",
  dead: "LOST",
  lost: "LOST",
};

const quotationToStatus: Record<string, string> = {
  notstarted: "NONE",
  inprogress: "DRAFTED",
  done: "SENT",
};

const goalStatus: Record<string, string> = {
  notstarted: "TODO",
  todo: "TODO",
  inprogress: "IN_PROGRESS",
  done: "DONE",
  dropped: "DROPPED",
  cancelled: "DROPPED",
};

const goalPriority: Record<string, string> = {
  high: "HIGH",
  medium: "MEDIUM",
  mediumlow: "LOW",
  low: "LOW",
};

/** Event management "Status" -> event status. */
const eventStatus: Record<string, string> = {
  notstarted: "PLANNED",
  planning: "PLANNED",
  pendingreview: "PLANNED",
  registrationopen: "CONFIRMED",
  confirmed: "CONFIRMED",
  done: "EXECUTED",
  cancelled: "ARCHIVED",
};

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");
const monthIndex = (name: string) => MONTHS.findIndex((m) => m.startsWith(name.toLowerCase().slice(0, 3)));

/**
 * A Notion date cell -> `YYYY-MM-DD`, or "" when unreadable. Handles ISO, "November 12, 2026 3:00 PM",
 * "12 Nov 2026", ranges ("A → B", first day wins), a trailing "(GMT+5:30)" and Notion's MM/DD/YYYY format.
 */
export function toDay(value: string): string {
  const text = cleanRelation(value).split("→")[0].replace(/\([^)]*\)/g, "").trim();
  if (!text) return "";

  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return valid(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const named = /^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(text);
  if (named) {
    const month = monthIndex(named[1]);
    return month < 0 ? "" : valid(Number(named[3]), month + 1, Number(named[2]));
  }

  const dayFirst = /^(\d{1,2})\s+([A-Za-z]{3,})\.?,?\s+(\d{4})/.exec(text);
  if (dayFirst) {
    const month = monthIndex(dayFirst[2]);
    return month < 0 ? "" : valid(Number(dayFirst[3]), month + 1, Number(dayFirst[1]));
  }

  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  if (us) return valid(Number(us[3]), Number(us[1]), Number(us[2]));

  return "";
}

function valid(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
  return `${year}-${pad(month)}-${pad(day)}`;
}

const MAX_INT4 = 2_147_483_647;

/** "₹1,18,000.50" / "$500" / "1180000" -> paise; null when unreadable, not positive or too large for the column. */
export function amountToPaise(value: string): number | null {
  const text = value.replace(/₹|rs\.?|inr|\$|\s|,/gi, "");
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? "").padEnd(3, "0");
  // Round half up on the third decimal without going through floats.
  let result = Number(match[1]) * 100 + Number(fraction.slice(0, 2));
  if (Number(fraction[2]) >= 5) result += 1;
  if (!Number.isSafeInteger(result) || result <= 0 || result > MAX_INT4) return null;
  return result;
}

export function splitContact(value: string): { email: string | null; phone: string | null } {
  const text = value.trim();
  if (!text) return { email: null, phone: null };
  const email = /[^\s,;]+@[^\s,;]+\.[^\s,;]+/.exec(text)?.[0] ?? null;
  const phoneMatch = /\+?\d[\d\s-]{6,}\d/.exec(email ? text.replace(email, "") : text);
  return { email, phone: phoneMatch ? phoneMatch[0].replace(/[\s-]/g, "") : null };
}

/** Event type from the name first (the team names events by format), then the Notion category. */
function eventType(name: string, category: string): string {
  const text = `${name} ${category}`.toLowerCase();
  if (text.includes("ideathon") || text.includes("hackathon") || text.includes("challenge")) return "IDEATHON";
  if (text.includes("sprint")) return "SPRINT";
  if (text.includes("bootcamp")) return "BOOTCAMP";
  if (text.includes("meetup")) return "MEETUP";
  return "WORKSHOP";
}

export async function importNotionExtras(
  db: Db,
  input: ExtraInput,
  options: { dryRun: boolean; orgId?: string; goalMonth?: string }
): Promise<ExtraReport> {
  const orgId = options.orgId ?? "default";
  const { dryRun } = options;
  const report: ExtraReport = { leads: emptyReport(), goals: emptyReport(), transactions: emptyReport(), events: emptyReport() };
  const { companies, contacts, deals, dealStageHistory, goals, ledgerEntries, expenseCategories, events } = schema;
  const now = () => new Date();

  const companyByName = new Map<string, string>();
  const companyRows = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(and(eq(companies.orgId, orgId), isNull(companies.archivedAt)));
  companyRows.forEach((row) => companyByName.set(row.name.toLowerCase(), row.id));

  // --- leads -> companies (prospects) + deals + one contact -----------------------
  if (input.leads) {
    for (const [index, rec] of toRecords(input.leads).entries()) {
      const row = `leads row ${index + 2}`;
      const personName = pick(rec, ["leadname", "name", "lead", "title"]);
      const business = pick(rec, ["bname", "businessname", "business", "company"]);
      const companyName = business || personName;
      if (!companyName) {
        report.leads.skipped++;
        report.leads.warnings.push(`${row}: no name`);
        continue;
      }

      const statusKey = normaliseHeader(pick(rec, ["status", "stage"]));
      const stage: DealStage = leadStatusToStage[statusKey] ?? "LEAD";
      if (statusKey && !leadStatusToStage[statusKey]) report.leads.warnings.push(`${row}: unknown status "${statusKey}", used LEAD`);

      const externalId = `notion:leads:${slug(companyName)}:${slug(personName || companyName)}`;
      const existing = await db
        .select({ id: deals.id })
        .from(deals)
        .where(and(eq(deals.orgId, orgId), eq(deals.externalId, externalId)))
        .limit(1);
      if (existing[0]) {
        report.leads.skipped++;
        continue;
      }
      report.leads.created++;
      if (dryRun) continue;

      const referrer = cleanRelation(pick(rec, ["referredby", "referrer", "reference"])) || null;
      const productType = pick(rec, ["bproducttype", "producttype", "product", "industry"]);
      const source = referrer ? "Referral" : "Notion import";

      let companyId = companyByName.get(companyName.toLowerCase());
      if (!companyId) {
        const [created] = await db
          .insert(companies)
          .values({
            orgId,
            externalId: `notion:leads:${slug(companyName)}`,
            name: companyName,
            lifecycle: stage === "WON" ? "ACTIVE" : "PROSPECT",
            source,
            referrer,
            notes: productType ? `Business type: ${productType}` : null,
            createdAt: now(),
            updatedAt: now(),
          })
          .onConflictDoNothing()
          .returning({ id: companies.id });
        companyId =
          created?.id ??
          (
            await db
              .select({ id: companies.id })
              .from(companies)
              .where(and(eq(companies.orgId, orgId), eq(companies.externalId, `notion:leads:${slug(companyName)}`)))
              .limit(1)
          )[0].id;
        companyByName.set(companyName.toLowerCase(), companyId);
      }

      const block = pick(rec, ["currentblock", "blocker"]);
      const reason = pick(rec, ["reasonfornotconverting", "lostreason", "reason"]);
      const closed = stage === "WON" || stage === "LOST";
      const [deal] = await db
        .insert(deals)
        .values({
          orgId,
          companyId,
          externalId,
          title: productType ? `${companyName} · ${productType}` : companyName,
          stage,
          source,
          referrer,
          quotationStatus: quotationToStatus[normaliseHeader(pick(rec, ["quotationstatus", "quotation"]))] ?? "NONE",
          // An open lead keeps Notion's "reason for not converting" as part of its running blocker note.
          currentBlock: (stage === "LOST" ? block : [block, reason].filter(Boolean).join(" · ")) || null,
          lostReason: stage === "LOST" ? reason || null : null,
          closedAt: closed ? now() : null,
          createdAt: now(),
          updatedAt: now(),
        })
        .returning({ id: deals.id });
      await db.insert(dealStageHistory).values({ orgId, dealId: deal.id, fromStage: null, toStage: stage, note: "Imported from Notion" });

      const { email, phone } = splitContact(pick(rec, ["contact", "phone", "email", "mobile"]));
      if ((email || phone) && personName) {
        await db
          .insert(contacts)
          .values({ orgId, companyId, externalId: `${externalId}:contact`, name: personName, email, phone, whatsapp: phone, createdAt: now(), updatedAt: now() })
          .onConflictDoNothing();
      }
    }
  }

  // --- goals -----------------------------------------------------------------------
  if (input.goals) {
    for (const [index, rec] of toRecords(input.goals).entries()) {
      const row = `goals row ${index + 2}`;
      const title = pick(rec, ["projectname", "goal", "name", "title"]);
      if (!title) {
        report.goals.skipped++;
        report.goals.warnings.push(`${row}: no title`);
        continue;
      }
      const startDate = toDay(pick(rec, ["startdate", "start"])) || null;
      const dueDate = toDay(pick(rec, ["enddate", "duedate", "due", "date"])) || null;
      const month = (startDate ?? dueDate)?.slice(0, 7) ?? options.goalMonth;
      if (!month) {
        report.goals.skipped++;
        report.goals.warnings.push(`${row}: no start or end date (pass --goal-month=YYYY-MM)`);
        continue;
      }
      const statusKey = normaliseHeader(pick(rec, ["status"]));
      if (statusKey && !goalStatus[statusKey]) report.goals.warnings.push(`${row}: unknown status "${statusKey}", used TODO`);
      const assignee = cleanRelation(pick(rec, ["assignee", "owner"]));
      const values = {
        month,
        title,
        team: pick(rec, ["team"]) || null,
        priority: goalPriority[normaliseHeader(pick(rec, ["priority"]))] ?? "MEDIUM",
        status: goalStatus[statusKey] ?? "TODO",
        startDate,
        dueDate,
        notes: assignee ? `Assignee: ${assignee}` : null,
      };

      const found = await db
        .select({ id: goals.id })
        .from(goals)
        .where(and(eq(goals.orgId, orgId), eq(goals.month, month), sql`lower(${goals.title}) = ${title.toLowerCase()}`))
        .limit(1);
      if (found[0]) {
        report.goals.updated++;
        if (!dryRun) await db.update(goals).set({ ...values, updatedAt: now() }).where(eq(goals.id, found[0].id));
      } else {
        report.goals.created++;
        if (!dryRun) await db.insert(goals).values({ orgId, ...values, createdBy: "notion-import" });
      }
    }
  }

  // --- transactions -> ledger --------------------------------------------------------
  if (input.transactions) {
    const categoryByName = new Map<string, string>();
    const categories = await db
      .select({ id: expenseCategories.id, name: expenseCategories.name })
      .from(expenseCategories)
      .where(eq(expenseCategories.orgId, orgId));
    categories.forEach((c) => categoryByName.set(c.name.toLowerCase(), c.id));
    const seen = new Map<string, number>();

    for (const [index, rec] of toRecords(input.transactions).entries()) {
      const row = `transactions row ${index + 2}`;
      const name = pick(rec, ["nameoftransaction", "name", "title", "description"]);
      const typeKey = normaliseHeader(pick(rec, ["type", "kind"]));
      const kind = typeKey === "income" ? "INCOME" : typeKey === "expense" ? "EXPENSE" : null;
      const amountPaise = amountToPaise(pick(rec, ["amount"]));
      const entryDate = toDay(pick(rec, ["date", "transactiondate"]));

      if (!kind || amountPaise === null || !entryDate) {
        report.transactions.skipped++;
        report.transactions.warnings.push(`${row}: needs Type (Income or Expense), a positive Amount and a Date`);
        continue;
      }

      const project = cleanRelation(pick(rec, ["linkedproject", "project", "client"]));
      const companyId = project ? companyByName.get(project.toLowerCase()) : undefined;

      const categoryName = pick(rec, ["category"]);
      let categoryId: string | null = categoryName ? (categoryByName.get(categoryName.toLowerCase()) ?? null) : null;
      if (categoryName && !categoryId && !dryRun) {
        const [created] = await db.insert(expenseCategories).values({ orgId, name: categoryName }).returning({ id: expenseCategories.id });
        categoryId = created.id;
        categoryByName.set(categoryName.toLowerCase(), categoryId);
      }

      // Two identical rows (same name, day, amount, kind) are two real transactions: number them.
      const baseKey = `notion:transactions:${slug(name) || "untitled"}:${entryDate}:${amountPaise}:${kind}`;
      const occurrence = (seen.get(baseKey) ?? 0) + 1;
      seen.set(baseKey, occurrence);
      const sourceId = occurrence === 1 ? baseKey : `${baseKey}:${occurrence}`;

      const values = {
        kind,
        entryDate,
        amountPaise,
        categoryId,
        description: [name, project && !companyId ? `(${project})` : ""].filter(Boolean).join(" "),
        companyId: companyId ?? null,
      };

      const found = await db
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(and(eq(ledgerEntries.orgId, orgId), eq(ledgerEntries.sourceType, "IMPORT"), eq(ledgerEntries.sourceId, sourceId)))
        .limit(1);
      if (found[0]) {
        report.transactions.updated++;
        if (!dryRun) await db.update(ledgerEntries).set(values).where(eq(ledgerEntries.id, found[0].id));
      } else {
        report.transactions.created++;
        if (!dryRun) await db.insert(ledgerEntries).values({ orgId, ...values, sourceType: "IMPORT", sourceId, createdBy: "notion-import" });
      }
    }
  }

  // --- events ----------------------------------------------------------------------
  if (input.events) {
    for (const [index, rec] of toRecords(input.events).entries()) {
      const row = `events row ${index + 2}`;
      const name = pick(rec, ["eventname", "name", "title", "event"]);
      if (!name) {
        report.events.skipped++;
        report.events.warnings.push(`${row}: no name`);
        continue;
      }
      const date = toDay(pick(rec, ["eventdate", "date"])) || null;
      const statusKey = normaliseHeader(pick(rec, ["status"]));
      if (statusKey && !eventStatus[statusKey]) report.events.warnings.push(`${row}: unknown status "${statusKey}", used PLANNED`);
      const category = pick(rec, ["category", "type"]);
      const format = pick(rec, ["format"]);
      const budget = pick(rec, ["budget"]);
      const owner = cleanRelation(pick(rec, ["eventowner", "owner"]));

      const values = {
        name,
        type: eventType(name, category),
        status: eventStatus[statusKey] ?? "PLANNED",
        date,
        venue: pick(rec, ["venue", "location"]) || null,
        docUrl: pick(rec, ["eventurl", "url", "link"]) || null,
        notes:
          [category && `Category: ${category}`, format && `Format: ${format}`, budget && `Budget: ${budget}`, owner && `Owner: ${owner}`]
            .filter(Boolean)
            .join(" · ") || null,
      };

      const found = await db
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.orgId, orgId), sql`lower(${events.name}) = ${name.toLowerCase()}`, date ? eq(events.date, date) : isNull(events.date)))
        .limit(1);
      if (found[0]) {
        report.events.updated++;
        if (!dryRun) await db.update(events).set({ ...values, updatedAt: now() }).where(eq(events.id, found[0].id));
      } else {
        report.events.created++;
        if (!dryRun) await db.insert(events).values({ orgId, ...values, createdBy: "notion-import" });
      }
    }
  }

  return report;
}
