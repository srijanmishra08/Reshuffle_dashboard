import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import { eventMoneyInputSchema } from "@/lib/schemas/finance";
import {
  eventInputSchema,
  eventListQuerySchema,
  eventPatchSchema,
  registrationBulkSchema,
  registrationInputSchema,
  registrationPatchSchema,
  teamMemberInputSchema,
} from "@/lib/schemas/events";
import { newId } from "@/lib/ids";
import { fail, ok } from "@/server/lib/result";
import { logActivity } from "@/server/services/activity";
import type { ServiceContext } from "@/server/services/companies";
import { createDeal } from "@/server/services/deals";
import { createEntry } from "@/server/services/finance";
import { type DbOrTx, todayIst } from "@/server/services/invoices";

const { events, eventTeam, eventRegistrations, companies, ledgerEntries } = schema;

type EventRow = typeof events.$inferSelect;

/**
 * Keeps the ledger in step with one signup. A paid signup at a ticket price above zero has exactly one INCOME entry
 * (source EVENT_TICKET, the signup id), dated the day it was marked paid at the price of that day; unpaid or free has none.
 * Changing the ticket price later leaves entries already booked alone, since that is what was collected.
 */
async function syncTicketIncome(
  db: DbOrTx,
  ctx: ServiceContext,
  event: EventRow,
  reg: { id: string; name: string; paid: boolean }
) {
  if (reg.paid && event.ticketPricePaise > 0) {
    await db
      .insert(ledgerEntries)
      .values({
        orgId: ctx.orgId,
        kind: "INCOME",
        entryDate: todayIst(),
        amountPaise: event.ticketPricePaise,
        description: `Ticket: ${reg.name}`.slice(0, 300),
        eventId: event.id,
        sourceType: "EVENT_TICKET",
        sourceId: reg.id,
        createdBy: ctx.userId,
      })
      .onConflictDoNothing();
  } else {
    await removeTicketIncome(db, ctx, reg.id);
  }
}

function removeTicketIncome(db: DbOrTx, ctx: ServiceContext, regId: string) {
  return db
    .delete(ledgerEntries)
    .where(
      and(
        eq(ledgerEntries.orgId, ctx.orgId),
        eq(ledgerEntries.sourceType, "EVENT_TICKET"),
        eq(ledgerEntries.sourceId, regId)
      )
    );
}

function audit(db: Db, ctx: ServiceContext, action: string, id: string) {
  return logActivity(
    { actorId: ctx.userId, action: `event.${action}`, module: "events", entityType: "event", entityId: id },
    db
  );
}

export async function listEvents(db: Db, ctx: ServiceContext, raw: unknown) {
  const parsed = eventListQuerySchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid query", parsed.error.flatten());
  const conditions = [eq(events.orgId, ctx.orgId)];
  if (parsed.data.status) conditions.push(eq(events.status, parsed.data.status));
  const rows = await db
    .select()
    .from(events)
    .where(and(...conditions))
    .orderBy(asc(events.date), desc(events.createdAt));
  const counts = await db
    .select({
      eventId: eventRegistrations.eventId,
      registered: count(),
      paid: sql<number>`count(*) filter (where ${eventRegistrations.paid})`.mapWith(Number),
    })
    .from(eventRegistrations)
    .where(eq(eventRegistrations.orgId, ctx.orgId))
    .groupBy(eventRegistrations.eventId);
  const byEvent = new Map(counts.map((c) => [c.eventId, c]));
  return ok(
    rows.map((e) => ({
      ...e,
      registered: byEvent.get(e.id)?.registered ?? 0,
      paidCount: byEvent.get(e.id)?.paid ?? 0,
    }))
  );
}

async function findEvent(db: Db, ctx: ServiceContext, id: string) {
  const rows = await db
    .select()
    .from(events)
    .where(and(eq(events.id, id), eq(events.orgId, ctx.orgId)))
    .limit(1);
  return rows[0] ?? null;
}

/** Event with its team, registrations and a revenue figure (paid registrations x ticket price). */
export async function getEvent(db: Db, ctx: ServiceContext, id: string) {
  const event = await findEvent(db, ctx, id);
  if (!event) return fail("NOT_FOUND", "Event not found");
  const [team, registrations] = await Promise.all([
    db
      .select()
      .from(eventTeam)
      .where(and(eq(eventTeam.eventId, id), eq(eventTeam.orgId, ctx.orgId)))
      .orderBy(asc(eventTeam.createdAt)),
    db
      .select()
      .from(eventRegistrations)
      .where(and(eq(eventRegistrations.eventId, id), eq(eventRegistrations.orgId, ctx.orgId)))
      .orderBy(asc(eventRegistrations.createdAt)),
  ]);
  const paidCount = registrations.filter((r) => r.paid).length;
  return ok({
    ...event,
    team,
    registrations,
    registered: registrations.length,
    paidCount,
    attendedCount: registrations.filter((r) => r.attended).length,
    revenuePaise: paidCount * event.ticketPricePaise,
  });
}

export async function createEvent(db: Db, ctx: ServiceContext, raw: unknown) {
  const parsed = eventInputSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid event", parsed.error.flatten());
  const id = newId();
  await db.insert(events).values({ id, orgId: ctx.orgId, ...parsed.data, createdBy: ctx.userId });
  await audit(db, ctx, "created", id);
  return getEvent(db, ctx, id);
}

export async function updateEvent(db: Db, ctx: ServiceContext, id: string, raw: unknown) {
  const parsed = eventPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid event", parsed.error.flatten());
  if (!(await findEvent(db, ctx, id))) return fail("NOT_FOUND", "Event not found");
  await db
    .update(events)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(and(eq(events.id, id), eq(events.orgId, ctx.orgId)));
  await audit(db, ctx, "updated", id);
  return getEvent(db, ctx, id);
}

/**
 * Deleting an event removes its signups and with them their ticket income. Costs and other income typed in on the event
 * are ordinary ledger entries: they stay in the ledger, no longer linked to an event.
 */
export async function deleteEvent(db: Db, ctx: ServiceContext, id: string) {
  const removed = await db.transaction(async (tx) => {
    await tx
      .delete(ledgerEntries)
      .where(
        and(
          eq(ledgerEntries.orgId, ctx.orgId),
          eq(ledgerEntries.eventId, id),
          eq(ledgerEntries.sourceType, "EVENT_TICKET")
        )
      );
    return tx
      .delete(events)
      .where(and(eq(events.id, id), eq(events.orgId, ctx.orgId)))
      .returning({ id: events.id });
  });
  if (removed.length === 0) return fail("NOT_FOUND", "Event not found");
  await audit(db, ctx, "deleted", id);
  return ok({ id });
}

export async function addTeamMember(db: Db, ctx: ServiceContext, eventId: string, raw: unknown) {
  const parsed = teamMemberInputSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid team member", parsed.error.flatten());
  if (!(await findEvent(db, ctx, eventId))) return fail("NOT_FOUND", "Event not found");
  await db.insert(eventTeam).values({ orgId: ctx.orgId, eventId, ...parsed.data });
  await audit(db, ctx, "team_added", eventId);
  return getEvent(db, ctx, eventId);
}

export async function removeTeamMember(db: Db, ctx: ServiceContext, eventId: string, memberId: string) {
  const removed = await db
    .delete(eventTeam)
    .where(and(eq(eventTeam.id, memberId), eq(eventTeam.eventId, eventId), eq(eventTeam.orgId, ctx.orgId)))
    .returning({ id: eventTeam.id });
  if (removed.length === 0) return fail("NOT_FOUND", "Team member not found");
  await audit(db, ctx, "team_removed", eventId);
  return getEvent(db, ctx, eventId);
}

export async function addRegistration(db: Db, ctx: ServiceContext, eventId: string, raw: unknown) {
  const parsed = registrationInputSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid registration", parsed.error.flatten());
  return insertRegistrations(db, ctx, eventId, [parsed.data]);
}

/** Bulk add, used by the CSV import. All rows are validated before any is written. */
export async function addRegistrations(db: Db, ctx: ServiceContext, eventId: string, raw: unknown) {
  const parsed = registrationBulkSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid registrations", parsed.error.flatten());
  return insertRegistrations(db, ctx, eventId, parsed.data.rows);
}

async function insertRegistrations(
  db: Db,
  ctx: ServiceContext,
  eventId: string,
  rows: { name: string; contact?: string | null; paid: boolean; attended: boolean }[]
) {
  const event = await findEvent(db, ctx, eventId);
  if (!event) return fail("NOT_FOUND", "Event not found");
  if (event.capacity != null) {
    const [{ n }] = await db
      .select({ n: count() })
      .from(eventRegistrations)
      .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.orgId, ctx.orgId)));
    if (n + rows.length > event.capacity) {
      return fail("CONFLICT", `Capacity is ${event.capacity}; ${n} already registered`);
    }
  }
  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(eventRegistrations)
      .values(rows.map((r) => ({ orgId: ctx.orgId, eventId, ...r })))
      .returning({ id: eventRegistrations.id, name: eventRegistrations.name, paid: eventRegistrations.paid });
    for (const reg of inserted) if (reg.paid) await syncTicketIncome(tx, ctx, event, reg);
  });
  await audit(db, ctx, "registrations_added", eventId);
  return getEvent(db, ctx, eventId);
}

export async function updateRegistration(
  db: Db,
  ctx: ServiceContext,
  eventId: string,
  regId: string,
  raw: unknown
) {
  const parsed = registrationPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid registration", parsed.error.flatten());
  const event = await findEvent(db, ctx, eventId);
  if (!event) return fail("NOT_FOUND", "Event not found");
  const updated = await db.transaction(async (tx) => {
    const rows = await tx
      .update(eventRegistrations)
      .set(parsed.data)
      .where(
        and(
          eq(eventRegistrations.id, regId),
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.orgId, ctx.orgId)
        )
      )
      .returning({ id: eventRegistrations.id, name: eventRegistrations.name, paid: eventRegistrations.paid });
    if (rows[0] && parsed.data.paid !== undefined) await syncTicketIncome(tx, ctx, event, rows[0]);
    return rows;
  });
  if (updated.length === 0) return fail("NOT_FOUND", "Registration not found");
  await audit(db, ctx, "registration_updated", eventId);
  return getEvent(db, ctx, eventId);
}

export async function removeRegistration(db: Db, ctx: ServiceContext, eventId: string, regId: string) {
  const removed = await db.transaction(async (tx) => {
    const rows = await tx
      .delete(eventRegistrations)
      .where(
        and(
          eq(eventRegistrations.id, regId),
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.orgId, ctx.orgId)
        )
      )
      .returning({ id: eventRegistrations.id });
    if (rows.length > 0) await removeTicketIncome(tx, ctx, regId);
    return rows;
  });
  if (removed.length === 0) return fail("NOT_FOUND", "Registration not found");
  await audit(db, ctx, "registration_removed", eventId);
  return getEvent(db, ctx, eventId);
}

/**
 * Turns an event signup into a lead: a prospect company named after the signup and a deal at "New lead", with
 * "Event" as its source and the event as the referrer. A signup becomes a lead once; asking again returns the same lead.
 */
export async function makeLeadFromRegistration(db: Db, ctx: ServiceContext, eventId: string, regId: string) {
  const event = await findEvent(db, ctx, eventId);
  if (!event) return fail("NOT_FOUND", "Event not found");
  const found = await db
    .select()
    .from(eventRegistrations)
    .where(and(eq(eventRegistrations.id, regId), eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.orgId, ctx.orgId)))
    .limit(1);
  const reg = found[0];
  if (!reg) return fail("NOT_FOUND", "Registration not found");
  if (reg.dealId) return ok({ dealId: reg.dealId, created: false });

  const deal = await createDeal(db, ctx, {
    companyName: reg.name,
    title: `${reg.name} (from ${event.name})`,
    source: "Event",
    referrer: event.name,
  });
  if (!deal.ok) return deal;

  // Keep how to reach them on the client, since a signup only has one free-text contact field.
  if (reg.contact) {
    await db
      .update(companies)
      .set({ notes: `Signed up for ${event.name}: ${reg.contact}`, updatedAt: new Date() })
      .where(and(eq(companies.id, deal.data.companyId), eq(companies.orgId, ctx.orgId)));
  }
  await db.update(eventRegistrations).set({ dealId: deal.data.id }).where(eq(eventRegistrations.id, regId));
  await audit(db, ctx, "registration_made_lead", eventId);
  return ok({ dealId: deal.data.id, created: true });
}

/**
 * The event's money as the ledger sees it: ticket income booked from paid signups, other income and costs entered on the
 * event, and the net. For admins and managers (the route checks), since it lists ledger entries.
 */
export async function getEventMoney(db: Db, ctx: ServiceContext, id: string) {
  const event = await findEvent(db, ctx, id);
  if (!event) return fail("NOT_FOUND", "Event not found");
  const entries = await db
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.orgId, ctx.orgId), eq(ledgerEntries.eventId, id)))
    .orderBy(desc(ledgerEntries.entryDate), desc(ledgerEntries.createdAt));
  const sum = (pick: (e: (typeof entries)[number]) => boolean) =>
    entries.filter(pick).reduce((total, e) => total + e.amountPaise, 0);
  const ticketIncomePaise = sum((e) => e.kind === "INCOME" && e.sourceType === "EVENT_TICKET");
  const otherIncomePaise = sum((e) => e.kind === "INCOME" && e.sourceType !== "EVENT_TICKET");
  const costsPaise = sum((e) => e.kind === "EXPENSE");
  return ok({
    eventId: id,
    ticketIncomePaise,
    otherIncomePaise,
    costsPaise,
    netPaise: ticketIncomePaise + otherIncomePaise - costsPaise,
    entries,
  });
}

/** Adds a cost or other income to an event as a manual ledger entry, so it shows in Finance and can be deleted there. */
export async function addEventMoney(db: Db, ctx: ServiceContext, id: string, raw: unknown) {
  const parsed = eventMoneyInputSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", "Invalid entry", parsed.error.flatten());
  if (!(await findEvent(db, ctx, id))) return fail("NOT_FOUND", "Event not found");
  const created = await createEntry(db, ctx, { ...parsed.data, eventId: id });
  if (!created.ok) return created;
  await audit(db, ctx, "money_added", id);
  return getEventMoney(db, ctx, id);
}
