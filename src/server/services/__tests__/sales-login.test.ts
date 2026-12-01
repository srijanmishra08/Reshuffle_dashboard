import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/server/db/client";
import type { MailProvider } from "@/server/lib/mail/provider";
import type { ServiceContext } from "@/server/services/companies";
import { createContact, listContacts } from "@/server/services/contacts";
import { createDeal, getDeal, listDeals, transitionDeal, updateDeal } from "@/server/services/deals";
import { listFollowUpDesk, recordFollowUp } from "@/server/services/follow-ups";
import { createInteraction, createMeeting, listDueFollowUps, listInteractions, listMeetings, setNextActionDone } from "@/server/services/interactions";
import { processQueue, sendMail } from "@/server/services/outbound-mail";
import { listStaff } from "@/server/services/staff";
import { createTestDb } from "@/test/db";

const admin: ServiceContext = { orgId: "default", userId: "boss" };
const asha: ServiceContext = { orgId: "default", userId: "asha", ownOnly: true };
const ravi: ServiceContext = { orgId: "default", userId: "ravi", ownOnly: true };

// 10:00 am IST on 1 December 2026.
const now = new Date("2026-12-01T04:30:00Z");
/** The 03:00 UTC mail cron on a given day. */
const cronOn = (day: string) => new Date(`${day}T03:00:00Z`);

let db: Db;
let cleanup: () => void;

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
  await db.insert(schema.user).values(
    [
      ["boss", "ADMIN"],
      ["asha", "SALES"],
      ["ravi", "SALES"],
    ].map(([id, role]) => ({ id, name: id, email: `${id}@example.test`, emailVerified: true, role, orgId: "default", active: true, createdAt: new Date(), updatedAt: new Date() }))
  );
});
afterAll(() => cleanup());

function provider() {
  let n = 0;
  const send = vi.fn<MailProvider["send"]>(async () => ({ id: `gm-${++n}`, threadId: null }));
  return { fromEmail: "company@example.test", send } satisfies MailProvider;
}

let leadNumber = 0;
async function lead(ctx: ServiceContext, companyName = `Client ${++leadNumber}`) {
  const made = await createDeal(db, ctx, { companyName, title: "Website" });
  if (!made.ok) throw new Error(made.error);
  return made.data;
}

const email = (when: "NOW" | "ON_DATE") => ({ when, to: "buyer@example.test", subject: "Checking in", body: "Hello" });
const record = (ctx: ServiceContext, dealId: string, extra: Record<string, unknown>, mail: MailProvider | null = provider()) =>
  recordFollowUp(db, ctx, { dealId, type: "CALL", note: "Spoke to them", idempotencyKey: crypto.randomUUID(), ...extra }, { provider: mail, now });

const mailFor = (dealId: string) =>
  db.select().from(schema.outboundMessages).where(eq(schema.outboundMessages.dealId, dealId));

describe("a salesperson's leads", () => {
  it("always owns the leads they record and cannot give them away", async () => {
    const made = await createDeal(db, asha, { companyName: "Own Co", title: "Site", ownerId: "ravi" });
    expect(made).toMatchObject({ ok: true, data: { ownerId: "asha" } });
    if (!made.ok) return;
    expect(await updateDeal(db, asha, made.data.id, { ownerId: "ravi" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("cannot see or change another person's lead", async () => {
    const theirs = await lead(ravi);
    const mine = await lead(asha);
    const listed = await listDeals(db, asha, {});
    expect(listed.ok && listed.data.every((d) => d.ownerId === "asha")).toBe(true);
    expect(listed.ok && listed.data.some((d) => d.id === mine.id)).toBe(true);
    expect(await getDeal(db, asha, theirs.id)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await updateDeal(db, asha, theirs.id, { title: "Mine now" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await transitionDeal(db, asha, theirs.id, { to: "CONTACTED" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await record(asha, theirs.id, {})).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("cannot reach another person's client, even by typing its name on a new lead", async () => {
    const theirs = await lead(ravi, "Guarded Traders");
    expect(await createDeal(db, asha, { companyName: "guarded traders", title: "Sneaky" })).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await createDeal(db, asha, { companyId: theirs.companyId, title: "Sneaky" })).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await listContacts(db, asha, theirs.companyId)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await listInteractions(db, asha, theirs.companyId)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await createContact(db, asha, theirs.companyId, { name: "X" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    const provided = provider();
    const send = { kind: "FOLLOWUP", to: "a@example.test", subject: "Hi", body: "Hi", companyId: theirs.companyId, idempotencyKey: "sales-send-0001" };
    expect(await sendMail(db, asha, send, { provider: provided })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await sendMail(db, asha, { ...send, companyId: undefined }, { provider: provided })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(provided.send).not.toHaveBeenCalled();
  });

  it("on a shared client, hides the other person's notes and meetings", async () => {
    const mine = await lead(asha, "Shared Co");
    const theirs = await createDeal(db, admin, { companyId: mine.companyId, title: "Second job", ownerId: "ravi" });
    if (!theirs.ok) throw new Error(theirs.error);
    const note = await createInteraction(db, ravi, mine.companyId, { dealId: theirs.data.id, type: "CALL", summary: "Ravi's note", nextAction: "Call", nextActionAt: "2026-12-01T05:00:00.000Z" });
    if (!note.ok) throw new Error(note.error);
    await createMeeting(db, ravi, mine.companyId, { dealId: theirs.data.id, title: "Ravi's meeting", at: "2026-12-02T05:00:00.000Z" });

    expect(await listInteractions(db, asha, mine.companyId)).toMatchObject({ ok: true, data: [] });
    expect(await listMeetings(db, asha, mine.companyId)).toMatchObject({ ok: true, data: [] });
    expect(await setNextActionDone(db, asha, mine.companyId, note.data.id, { done: true })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await createInteraction(db, asha, mine.companyId, { dealId: theirs.data.id, type: "CALL", summary: "x" })).toMatchObject({ ok: false, code: "VALIDATION" });
    const due = await listDueFollowUps(db, asha, new Date("2026-12-31T00:00:00Z"));
    expect(due.ok && due.data.some((d) => d.id === note.data.id)).toBe(false);
  });

  it("sees only themselves in the owner list", async () => {
    expect(await listStaff(db, asha)).toMatchObject({ ok: true, data: [{ id: "asha" }] });
    const all = await listStaff(db, admin);
    expect(all.ok && all.data.map((m) => m.id).sort()).toEqual(["asha", "boss", "ravi"]);
  });
});

describe("the follow-up desk", () => {
  it("records the touch, moves the date and emails at once", async () => {
    const mine = await lead(asha);
    const mail = provider();
    const result = await record(asha, mine.id, { nextDate: "2026-12-05", email: email("NOW") }, mail);
    expect(result).toMatchObject({ ok: true, data: { mail: { status: "SENT" } } });
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(await getDeal(db, asha, mine.id)).toMatchObject({ ok: true, data: { nextFollowUp: "2026-12-05" } });
    const logged = await listInteractions(db, asha, mine.companyId, mine.id);
    expect(logged.ok && logged.data.map((i) => i.type).sort()).toEqual(["CALL", "EMAIL"]);
  });

  it("writes nothing when the request cannot be carried out", async () => {
    const mine = await lead(asha);
    expect(await record(asha, mine.id, { nextDate: "2026-12-05", email: email("NOW") }, null)).toMatchObject({ ok: false, code: "CONFLICT" });
    expect(await record(asha, mine.id, { nextDate: "2026-12-01", email: email("ON_DATE") })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await record(asha, mine.id, { email: email("ON_DATE") })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await record(asha, mine.id, { nextDate: "2026-11-30" })).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await listInteractions(db, asha, mine.companyId)).toMatchObject({ ok: true, data: [] });
  });

  it("holds a scheduled email until the morning of its date, then sends it once", async () => {
    const mine = await lead(asha);
    const mail = provider();
    await record(asha, mine.id, { nextDate: "2026-12-04", email: email("ON_DATE") }, mail);
    expect(mail.send).not.toHaveBeenCalled();

    const desk = await listFollowUpDesk(db, asha, now);
    expect(desk.ok && desk.data.leads.find((l) => l.id === mine.id)?.scheduledEmail).toEqual({ date: "2026-12-04", to: "buyer@example.test" });
    expect(desk.ok && desk.data.leads.every((l) => l.ownerName === "asha")).toBe(true);

    await processQueue(db, "default", mail, cronOn("2026-12-03"));
    expect(mail.send).not.toHaveBeenCalled();
    expect(await processQueue(db, "default", mail, cronOn("2026-12-04"))).toMatchObject({ followUps: 1 });
    await processQueue(db, "default", mail, cronOn("2026-12-05"));
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it("replaces the waiting email when scheduled again", async () => {
    const mine = await lead(asha);
    await record(asha, mine.id, { nextDate: "2026-12-04", email: email("ON_DATE") });
    await record(asha, mine.id, { nextDate: "2026-12-04", email: { ...email("ON_DATE"), subject: "Second draft" } });
    expect(await mailFor(mine.id)).toMatchObject([{ status: "QUEUED", subject: "Second draft" }]);
    await record(asha, mine.id, { nextDate: "2026-12-06", email: email("ON_DATE") });
    const statuses = (await mailFor(mine.id)).map((m) => m.status).sort();
    expect(statuses).toEqual(["CANCELLED", "QUEUED"]);
  });

  it.each([
    ["the date moves", (id: string) => updateDeal(db, asha, id, { nextFollowUp: "2026-12-09" })],
    ["it is marked done", (id: string) => updateDeal(db, asha, id, { nextFollowUp: null })],
    ["the lead is lost", (id: string) => transitionDeal(db, asha, id, { to: "LOST", lostReason: "Budget" })],
    ["the lead is reassigned", (id: string) => updateDeal(db, admin, id, { ownerId: "ravi" })],
  ])("cancels the scheduled email when %s", async (_why, change) => {
    const mine = await lead(asha);
    await record(asha, mine.id, { nextDate: "2026-12-04", email: email("ON_DATE") });
    expect(await change(mine.id)).toMatchObject({ ok: true });
    expect(await mailFor(mine.id)).toMatchObject([{ status: "CANCELLED" }]);
    const mail = provider();
    await processQueue(db, "default", mail, cronOn("2026-12-04"));
    expect(mail.send).not.toHaveBeenCalled();
  });

  it("checks the lead again at send time, however it was changed", async () => {
    const mine = await lead(asha);
    await record(asha, mine.id, { nextDate: "2026-12-04", email: email("ON_DATE") });
    await db.update(schema.deals).set({ stage: "WON" }).where(and(eq(schema.deals.id, mine.id), eq(schema.deals.orgId, "default")));
    const mail = provider();
    await processQueue(db, "default", mail, cronOn("2026-12-04"));
    expect(mail.send).not.toHaveBeenCalled();
    expect(await mailFor(mine.id)).toMatchObject([{ status: "CANCELLED" }]);
  });
});
