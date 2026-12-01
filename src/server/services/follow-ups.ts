import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { followUpInputSchema } from "@/lib/schemas/follow-ups";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import type { MailProvider } from "@/server/lib/mail/provider";
import { fail, ok } from "@/server/lib/result";
import { dealStageLabels, openDealStages, type DealStage } from "@/server/models/deals";
import type { ServiceContext } from "@/server/services/companies";
import { updateDeal } from "@/server/services/deals";
import { createInteraction, listDueFollowUps } from "@/server/services/interactions";
import { getMailProvider } from "@/server/services/mail-connection";
import { FOLLOW_UP_ENTITY, scheduleFollowUpMail, sendMail, type MailView } from "@/server/services/outbound-mail";

const { deals, companies, contacts, outboundMessages, user } = schema;

const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Open leads (a salesperson's own, otherwise everyone's) with who to contact and any email already waiting. */
export async function listFollowUpDesk(db: Db, ctx: ServiceContext, now = new Date()) {
  const leads = await db
    .select({
      id: deals.id,
      title: deals.title,
      stage: deals.stage,
      nextFollowUp: deals.nextFollowUp,
      companyId: deals.companyId,
      companyName: companies.name,
      ownerName: user.name,
    })
    .from(deals)
    .innerJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(user, eq(user.id, deals.ownerId))
    .where(
      and(
        eq(deals.orgId, ctx.orgId),
        inArray(deals.stage, [...openDealStages]),
        isNull(companies.archivedAt),
        ctx.ownOnly ? eq(deals.ownerId, ctx.userId) : undefined
      )
    )
    .orderBy(asc(deals.nextFollowUp), asc(companies.name));

  const companyIds = [...new Set(leads.map((l) => l.companyId))];
  const [people, waiting, due] = await Promise.all([
    companyIds.length
      ? db
          .select({ id: contacts.id, companyId: contacts.companyId, name: contacts.name, email: contacts.email, phone: contacts.phone, whatsapp: contacts.whatsapp })
          .from(contacts)
          .where(and(eq(contacts.orgId, ctx.orgId), inArray(contacts.companyId, companyIds), isNull(contacts.archivedAt)))
          .orderBy(asc(contacts.createdAt))
      : Promise.resolve([]),
    db
      .select({ dealId: outboundMessages.dealId, entityId: outboundMessages.entityId, to: outboundMessages.toEmail })
      .from(outboundMessages)
      .where(
        and(eq(outboundMessages.orgId, ctx.orgId), eq(outboundMessages.entityType, FOLLOW_UP_ENTITY), inArray(outboundMessages.status, ["QUEUED", "FAILED"]))
      ),
    listDueFollowUps(db, ctx, new Date(now.getTime() + WEEK_MS)),
  ]);

  const scheduled = new Map(waiting.map((m) => [m.dealId, { date: m.entityId?.split(":")[1] ?? "", to: m.to }]));
  return ok({
    today: istDay(now),
    leads: leads.map((l) => ({
      ...l,
      stageLabel: dealStageLabels[l.stage as DealStage] ?? l.stage,
      contacts: people.filter((p) => p.companyId === l.companyId),
      scheduledEmail: scheduled.get(l.id) ?? null,
    })),
    /** Next actions logged against a call or message; the lead dates are already in `leads`. */
    actions: due.ok ? due.data.filter((i) => i.kind === "TOUCH") : [],
  });
}

type Options = { provider?: MailProvider | null; now?: Date };

/** Logs what happened, moves the lead's next follow-up date and sends or schedules the email, in that order. */
export async function recordFollowUp(db: Db, ctx: ServiceContext, raw: unknown, options: Options = {}) {
  const parsed = followUpInputSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid follow-up", parsed.error.flatten());
  const input = parsed.data;
  const now = options.now ?? new Date();
  const today = istDay(now);

  const rows = await db
    .select({ id: deals.id, companyId: deals.companyId, ownerId: deals.ownerId })
    .from(deals)
    .where(and(eq(deals.id, input.dealId), eq(deals.orgId, ctx.orgId)))
    .limit(1);
  const deal = rows[0];
  if (!deal || (ctx.ownOnly && deal.ownerId !== ctx.userId)) return fail("NOT_FOUND", "Lead not found");

  // Everything that can be refused is checked before anything is written.
  if (input.nextDate && input.nextDate < today) return fail("VALIDATION", "The next follow-up date is in the past");
  if (input.email) {
    if (input.email.when === "ON_DATE" && (!input.nextDate || input.nextDate <= today)) {
      return fail("VALIDATION", "To send on the date, pick a date after today");
    }
    const provider = options.provider === undefined ? await getMailProvider(db, ctx.orgId) : options.provider;
    if (!provider) return fail("CONFLICT", "Gmail is not connected. An admin can connect it in Settings.");
  }

  const logged = await createInteraction(db, ctx, deal.companyId, {
    dealId: deal.id,
    contactId: input.contactId,
    type: input.type,
    summary: input.note,
  });
  if (!logged.ok) return logged;

  if (input.nextDate !== undefined) {
    const moved = await updateDeal(db, ctx, deal.id, { nextFollowUp: input.nextDate });
    if (!moved.ok) return moved;
  }

  let mail: MailView | null = null;
  if (input.email) {
    const { when, to, subject, body } = input.email;
    const sent =
      when === "NOW"
        ? await sendMail(
            db,
            ctx,
            { kind: "FOLLOWUP", to, subject, body, companyId: deal.companyId, contactId: input.contactId, dealId: deal.id, idempotencyKey: input.idempotencyKey },
            options
          )
        : await scheduleFollowUpMail(db, ctx, { dealId: deal.id, companyId: deal.companyId, contactId: input.contactId, to, subject, body, date: input.nextDate! }, options);
    if (!sent.ok) return sent;
    mail = sent.data;
  }

  return ok({ interactionId: logged.data.id, mail });
}
