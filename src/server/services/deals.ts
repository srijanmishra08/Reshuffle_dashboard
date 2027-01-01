import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import {
  dealInputSchema,
  dealListQuerySchema,
  dealPatchSchema,
  dealTransitionSchema,
  diagnosisSaveSchema,
} from "@/lib/schemas/deals";
import { newId } from "@/lib/ids";
import { fail, ok } from "@/server/lib/result";
import { logActivity } from "@/server/services/activity";
import { addCompanyModules, resolveModules } from "@/server/services/module-links";
import { isStaffMember } from "@/server/services/staff";
import { salesNodeLabels } from "@/server/services/sales-nodes";
import { canTransitionDeal, dealStageValues, type DealStage } from "@/server/models/deals";
import { ownsCompany, type ServiceContext } from "@/server/services/companies";
import { cancelScheduledFollowUps } from "@/server/services/outbound-mail";

const { deals, dealStageHistory, diagnoses, companies, contacts, dealModules, modulesLibrary, user } = schema;

type DealRow = typeof deals.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function findDeal(db: Db | Tx, orgId: string, id: string): Promise<DealRow | undefined> {
  const rows = await db
    .select()
    .from(deals)
    .where(and(eq(deals.id, id), eq(deals.orgId, orgId)))
    .limit(1);
  return rows[0];
}

/** A salesperson sees only the leads they own. Everyone else sees all. */
const canSeeDeal = (ctx: ServiceContext, deal: { ownerId: string | null }) => !ctx.ownOnly || deal.ownerId === ctx.userId;

function audit(db: Db, ctx: ServiceContext, action: string, id: string, metadata?: Record<string, unknown>) {
  return logActivity(
    { actorId: ctx.userId, action: `deal.${action}`, module: "sales", entityType: "deal", entityId: id, metadata },
    db
  );
}

export async function createDeal(db: Db, ctx: ServiceContext, raw: unknown) {
  const parsed = dealInputSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid deal", parsed.error.flatten());
  const input = parsed.data;
  // A salesperson's leads are always their own, whatever the request says.
  const ownerId = ctx.ownOnly ? ctx.userId : input.ownerId;

  if (ownerId && !(await isStaffMember(db, ctx.orgId, ownerId))) return fail("VALIDATION", "Unknown owner");
  const node = input.salesNodeId ? await salesNodeLabels(db, ctx.orgId, input.salesNodeId) : null;
  if (input.salesNodeId && !node) return fail("VALIDATION", "Unknown sales node");
  const resolved = await resolveModules(db, ctx.orgId, input.moduleIds);
  if (!resolved) return fail("VALIDATION", "Unknown module");
  const moduleIds = resolved.ids;
  // No value sent: take it from the chosen modules' library prices.
  const valueSent = typeof raw === "object" && raw !== null && "valuePaise" in raw;
  const valuePaise = valueSent ? input.valuePaise : resolved.pricePaise;

  const id = newId();
  let companyId = input.companyId ?? "";
  let newCompanyId: string | null = null;

  if (input.companyId) {
    const company = await db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.id, input.companyId), eq(companies.orgId, ctx.orgId)))
      .limit(1);
    if (company.length === 0) return fail("NOT_FOUND", "Company not found");
  } else {
    // New lead: reuse a company with the same name (ignoring case), otherwise create it as a PROSPECT.
    const name = input.companyName!;
    const match = await db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.orgId, ctx.orgId), isNull(companies.archivedAt), sql`lower(${companies.name}) = lower(${name})`))
      .limit(1);
    if (match[0]) companyId = match[0].id;
    else newCompanyId = companyId = newId();
  }
  // Adding a lead must not be a way into a client someone else looks after.
  if (ctx.ownOnly && !newCompanyId && !(await ownsCompany(db, ctx, companyId))) {
    return fail("CONFLICT", "This client already exists and someone else looks after it. Ask a manager to assign the lead to you.");
  }

  await db.transaction(async (tx: Tx) => {
    if (newCompanyId) {
      await tx.insert(companies).values({
        id: newCompanyId,
        orgId: ctx.orgId,
        name: input.companyName!,
        lifecycle: "PROSPECT",
        ownerId: ownerId ?? ctx.userId,
        source: input.source ?? node?.source ?? null,
        referrer: input.referrer ?? node?.referrer ?? null,
        createdBy: ctx.userId,
      });
    }
    if (input.contactName || input.contactEmail || input.contactPhone) {
      // A repeat lead for an existing client must not add the same address twice.
      const duplicate = input.contactEmail
        ? await tx
            .select({ id: contacts.id })
            .from(contacts)
            .where(and(eq(contacts.companyId, companyId), isNull(contacts.archivedAt), sql`lower(${contacts.email}) = ${input.contactEmail}`))
            .limit(1)
        : [];
      if (duplicate.length === 0) {
        await tx.insert(contacts).values({
          orgId: ctx.orgId,
          companyId,
          name: input.contactName ?? "Primary contact",
          phone: input.contactPhone ?? null,
          email: input.contactEmail ?? null,
          createdBy: ctx.userId,
        });
      }
    }
    await tx.insert(deals).values({
      id,
      orgId: ctx.orgId,
      companyId,
      title: input.title,
      valuePaise,
      engagementModel: input.engagementModel ?? null,
      source: input.source ?? node?.source ?? null,
      referrer: input.referrer ?? node?.referrer ?? null,
      salesNodeId: input.salesNodeId ?? null,
      quotationStatus: input.quotationStatus,
      currentBlock: input.currentBlock ?? null,
      temperature: input.temperature ?? null,
      expectedClose: input.expectedClose ?? null,
      nextFollowUp: input.nextFollowUp ?? null,
      ownerId: ownerId ?? ctx.userId,
    });
    await tx.insert(dealStageHistory).values({
      orgId: ctx.orgId,
      dealId: id,
      fromStage: null,
      toStage: "LEAD",
      changedBy: ctx.userId,
    });
    if (moduleIds.length > 0) {
      await tx.insert(dealModules).values(moduleIds.map((moduleId) => ({ orgId: ctx.orgId, dealId: id, moduleId })));
      await addCompanyModules(tx, ctx.orgId, companyId, moduleIds);
    }
  });
  if (newCompanyId) {
    await logActivity(
      { actorId: ctx.userId, action: "company.created", module: "crm", entityType: "company", entityId: newCompanyId, metadata: { name: input.companyName, via: "sales" } },
      db
    );
  }
  await audit(db, ctx, "created", id);
  return getDeal(db, ctx, id);
}

export async function updateDeal(db: Db, ctx: ServiceContext, id: string, raw: unknown) {
  const parsed = dealPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid deal", parsed.error.flatten());
  const patch = parsed.data;

  const existing = await findDeal(db, ctx.orgId, id);
  if (!existing || !canSeeDeal(ctx, existing)) return fail("NOT_FOUND", "Deal not found");
  if (ctx.ownOnly && patch.ownerId && patch.ownerId !== ctx.userId) return fail("FORBIDDEN", "You cannot reassign a lead");

  if (patch.ownerId && !(await isStaffMember(db, ctx.orgId, patch.ownerId))) return fail("VALIDATION", "Unknown owner");
  const node = patch.salesNodeId ? await salesNodeLabels(db, ctx.orgId, patch.salesNodeId) : null;
  if (patch.salesNodeId && !node) return fail("VALIDATION", "Unknown sales node");
  const { moduleIds: requestedModules, ...dealPatch } = patch;
  // Picking a sales node also sets the lead's source and referrer text, unless they are sent too.
  if (node) {
    if (dealPatch.source === undefined) dealPatch.source = node.source;
    if (dealPatch.referrer === undefined) dealPatch.referrer = node.referrer;
  }
  const resolvedModules = requestedModules === undefined ? undefined : await resolveModules(db, ctx.orgId, requestedModules);
  if (resolvedModules === null) return fail("VALIDATION", "Unknown module");
  const moduleIds = resolvedModules?.ids;

  const changes: Partial<typeof deals.$inferInsert> = { updatedAt: new Date() };
  for (const key of Object.keys(dealPatch) as (keyof typeof dealPatch)[]) {
    const value = dealPatch[key];
    if (value !== undefined) (changes as Record<string, unknown>)[key] = value;
  }

  await db.transaction(async (tx: Tx) => {
    await tx.update(deals).set(changes).where(and(eq(deals.id, id), eq(deals.orgId, ctx.orgId)));
    if (moduleIds) {
      await tx.delete(dealModules).where(and(eq(dealModules.dealId, id), eq(dealModules.orgId, ctx.orgId)));
      if (moduleIds.length > 0) {
        await tx.insert(dealModules).values(moduleIds.map((moduleId) => ({ orgId: ctx.orgId, dealId: id, moduleId })));
        await addCompanyModules(tx, ctx.orgId, existing.companyId, moduleIds);
      }
    }
  });
  // A waiting follow-up email belongs to one date and one owner.
  if (patch.ownerId !== undefined && patch.ownerId !== existing.ownerId) await cancelScheduledFollowUps(db, ctx.orgId, id);
  else if (patch.nextFollowUp !== undefined) await cancelScheduledFollowUps(db, ctx.orgId, id, patch.nextFollowUp);
  await audit(db, ctx, "updated", id, { fields: Object.keys(patch) });
  return getDeal(db, ctx, id);
}

export async function getDeal(db: Db, ctx: ServiceContext, id: string) {
  const deal = await findDeal(db, ctx.orgId, id);
  if (!deal || !canSeeDeal(ctx, deal)) return fail("NOT_FOUND", "Deal not found");

  const [company, history, entries, modules] = await Promise.all([
    db
      .select({ id: companies.id, name: companies.name, lifecycle: companies.lifecycle })
      .from(companies)
      .where(eq(companies.id, deal.companyId))
      .limit(1),
    db.select().from(dealStageHistory).where(eq(dealStageHistory.dealId, id)).orderBy(asc(dealStageHistory.at)),
    db.select().from(diagnoses).where(eq(diagnoses.dealId, id)).orderBy(asc(diagnoses.level), asc(diagnoses.bucket)),
    db
      .select({ id: modulesLibrary.id, name: modulesLibrary.name })
      .from(dealModules)
      .innerJoin(modulesLibrary, eq(modulesLibrary.id, dealModules.moduleId))
      .where(eq(dealModules.dealId, id))
      .orderBy(asc(modulesLibrary.name)),
  ]);

  const owner = deal.ownerId ? await db.select({ name: user.name }).from(user).where(eq(user.id, deal.ownerId)).limit(1) : [];

  return ok({ ...deal, ownerName: owner[0]?.name ?? null, company: company[0] ?? null, modules, history, diagnosis: summariseDiagnosis(entries), diagnosisEntries: entries });
}

export function summariseDiagnosis(entries: { bucket: string; painScore: number }[]) {
  const totals = new Map<string, { total: number; count: number }>();
  for (const e of entries) {
    const cur = totals.get(e.bucket) ?? { total: 0, count: 0 };
    cur.total += e.painScore;
    cur.count += 1;
    totals.set(e.bucket, cur);
  }
  return [...totals.entries()]
    .map(([bucket, v]) => ({ bucket, totalPain: v.total, answered: v.count }))
    .sort((a, b) => b.totalPain - a.totalPain);
}

export async function listDeals(db: Db, ctx: ServiceContext, rawQuery: unknown = {}) {
  const parsed = dealListQuerySchema.safeParse(rawQuery);
  if (!parsed.success) return fail("VALIDATION", "Invalid filters", parsed.error.flatten());
  const q = parsed.data;

  // Leads of a deleted (archived) client are hidden here as they are in Clients, so the lists agree.
  const conditions = [eq(deals.orgId, ctx.orgId), isNull(companies.archivedAt)];
  if (ctx.ownOnly) conditions.push(eq(deals.ownerId, ctx.userId));
  if (q.stage) conditions.push(eq(deals.stage, q.stage));
  if (q.source) conditions.push(eq(deals.source, q.source));
  if (q.ownerId) conditions.push(eq(deals.ownerId, q.ownerId));
  if (q.temperature) conditions.push(eq(deals.temperature, q.temperature));
  if (q.companyId) conditions.push(eq(deals.companyId, q.companyId));

  const rows = await db
    .select({
      id: deals.id,
      title: deals.title,
      stage: deals.stage,
      valuePaise: deals.valuePaise,
      companyId: deals.companyId,
      companyName: companies.name,
      source: deals.source,
      referrer: deals.referrer,
      salesNodeId: deals.salesNodeId,
      temperature: deals.temperature,
      quotationStatus: deals.quotationStatus,
      nextFollowUp: deals.nextFollowUp,
      ownerId: deals.ownerId,
      ownerName: user.name,
      updatedAt: deals.updatedAt,
    })
    .from(deals)
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(user, eq(user.id, deals.ownerId))
    .where(and(...conditions))
    .orderBy(desc(deals.updatedAt))
    .limit(q.limit)
    .offset(q.offset);

  const companyIds = [...new Set(rows.map((r) => r.companyId))];
  const people =
    companyIds.length === 0
      ? []
      : await db
          .select({ companyId: contacts.companyId, name: contacts.name, email: contacts.email, phone: contacts.phone })
          .from(contacts)
          .where(and(inArray(contacts.companyId, companyIds), isNull(contacts.archivedAt)))
          .orderBy(asc(contacts.createdAt));
  // The person to write to: the first contact that has an email, otherwise the first contact.
  const reach = (companyId: string) => {
    const mine = people.filter((p) => p.companyId === companyId);
    const pick = mine.find((p) => p.email) ?? mine[0];
    return { contactName: pick?.name ?? null, contactEmail: pick?.email ?? null, contactPhone: pick?.phone ?? null };
  };

  const attached =
    rows.length === 0
      ? []
      : await db
          .select({ dealId: dealModules.dealId, id: modulesLibrary.id, name: modulesLibrary.name })
          .from(dealModules)
          .innerJoin(modulesLibrary, eq(modulesLibrary.id, dealModules.moduleId))
          .where(inArray(dealModules.dealId, rows.map((r) => r.id)))
          .orderBy(asc(modulesLibrary.name));
  return ok(rows.map((r) => ({ ...r, ...reach(r.companyId), modules: attached.filter((m) => m.dealId === r.id).map(({ id, name }) => ({ id, name })) })));
}

/** Count and total value per stage, over the same rows the board shows. */
export async function pipelineSummary(db: Db, ctx: ServiceContext) {
  const rows = await db
    .select({
      stage: deals.stage,
      count: sql<number>`count(*)`,
      valuePaise: sql<number>`coalesce(sum(${deals.valuePaise}), 0)`,
    })
    .from(deals)
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .where(and(eq(deals.orgId, ctx.orgId), isNull(companies.archivedAt)))
    .groupBy(deals.stage);

  const byStage = new Map(rows.map((r) => [r.stage, r]));
  return ok(
    dealStageValues.map((stage) => ({
      stage,
      count: Number(byStage.get(stage)?.count ?? 0),
      valuePaise: Number(byStage.get(stage)?.valuePaise ?? 0),
    }))
  );
}

export async function transitionDeal(db: Db, ctx: ServiceContext, id: string, raw: unknown) {
  const parsed = dealTransitionSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid transition", parsed.error.flatten());
  const { to, lostReason, note } = parsed.data;

  const existing = await findDeal(db, ctx.orgId, id);
  if (!existing || !canSeeDeal(ctx, existing)) return fail("NOT_FOUND", "Deal not found");

  const from = existing.stage as DealStage;
  if (!canTransitionDeal(from, to)) {
    return fail("CONFLICT", `Cannot move a deal from ${from} to ${to}`);
  }
  if (to === "LOST" && !lostReason) {
    return fail("VALIDATION", "A lost reason is required");
  }

  const now = new Date();
  const moved = await db.transaction(async (tx: Tx) => {
    // Compare-and-set on the current stage so two concurrent moves cannot both apply.
    const claimed = await tx
      .update(deals)
      .set({
        stage: to,
        lostReason: to === "LOST" ? lostReason! : null,
        closedAt: to === "WON" || to === "LOST" ? now : null,
        updatedAt: now,
      })
      .where(and(eq(deals.id, id), eq(deals.orgId, ctx.orgId), eq(deals.stage, from)))
      .returning({ id: deals.id });
    if (claimed.length === 0) return false;

    await tx.insert(dealStageHistory).values({
      orgId: ctx.orgId,
      dealId: id,
      fromStage: from,
      toStage: to,
      note: note ?? (to === "LOST" ? lostReason : null) ?? null,
      changedBy: ctx.userId,
      at: now,
    });

    if (to === "WON") {
      // A won deal moves its company into onboarding (only from PROSPECT).
      await tx
        .update(companies)
        .set({ lifecycle: "ONBOARDING", updatedAt: now })
        .where(and(eq(companies.id, existing.companyId), eq(companies.lifecycle, "PROSPECT")));
    }
    return true;
  });
  if (!moved) return fail("CONFLICT", "Deal was moved by someone else; reload and retry");

  if (to === "WON" || to === "LOST") await cancelScheduledFollowUps(db, ctx.orgId, id);
  await audit(db, ctx, "transitioned", id, { from, to, lostReason });
  return getDeal(db, ctx, id);
}

/** Replace the diagnosis answers for a deal. A DIAGNOSED deal keeps its stage; moving stage is an explicit action. */
export async function saveDiagnosis(db: Db, ctx: ServiceContext, id: string, raw: unknown) {
  const parsed = diagnosisSaveSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid diagnosis", parsed.error.flatten());

  const existing = await findDeal(db, ctx.orgId, id);
  if (!existing) return fail("NOT_FOUND", "Deal not found");

  await db.transaction(async (tx: Tx) => {
    await tx.delete(diagnoses).where(and(eq(diagnoses.dealId, id), eq(diagnoses.orgId, ctx.orgId)));
    if (parsed.data.entries.length > 0) {
      await tx
        .insert(diagnoses)
        .values(parsed.data.entries.map((e) => ({ ...e, orgId: ctx.orgId, dealId: id })));
    }
  });
  await audit(db, ctx, "diagnosis_saved", id, { entries: parsed.data.entries.length });
  return getDeal(db, ctx, id);
}
