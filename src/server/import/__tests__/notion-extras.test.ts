import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { schema, type Db } from "@/server/db/client";
import { importNotion } from "@/server/import/notion";
import { amountToPaise, splitContact, toDay } from "@/server/import/notion-extras";

// Obviously fake data only. This repo is public. Headers match the real Notion databases.
const clients = `Name,Company,Process status
Test Person One,Example Co One,In progress
`;

const leads = `Lead Name ,B name,Referred by,Contact,B product type,Files & media,Status,quotation status,current block ,reason for not converting
Fake Lead A,Example Co One,Test Referrer,+91 00000 00002,legal,,proposal sent,In progress,waiting on budget,
Fake Lead B,Example Prospect Two,,b@example.test,agency,,dead,Not started,,chose a cheaper tool
Fake Lead C,,,,,,first call,,,still thinking
Fake Lead D,Example Prospect Four,,,manufacturing,,client,Done,,
Fake Lead E,Example Prospect Five,,,,,mystery,,,
,,,,,,lead,,,
`;

const goals = `Project name,Assignee,Attach file,End date,Place,Priority,Start date,Status,Team
Fake goal one,Test Person,,04/30/2026,,High,04/01/2026,In progress,"Business Development, Product Design"
Fake goal two,,,,,Medium low,,Done,
Fake goal three,,,"April 20, 2026",,,,Not started,Human Resources
,,,,,,,,
`;

const transactions = `Name of Transaction,Amount,Category,Date,Expense Amount,Income Amount,Linked Project,Month,Signed Amount,Type
Fake advance,"₹1,18,000.00",Invoice,"November 12, 2026",,,Example Co One (https://www.notion.so/abc),,,Income
Fake subscription,499,Software Subscription,"November 13, 2026",,,,,,Expense
Fake subscription,499,Software Subscription,"November 13, 2026",,,,,,Expense
Fake no type,100,,"November 13, 2026",,,,,,
Fake bad amount,abc,,"November 13, 2026",,,,,,Income
Fake unknown project,250.5,,2026-11-14,,,Some Other Project,,,Income
`;

const events = `Event name,Budget,Category,Event URL,Event date,Event owner,Format,Status,Venue
Fake redesign challenge,5000,Workshop,https://example.test/e1,"December 5, 2026",Test Person,In person,Registration open,Venue 1
Fake module session,,Webinar,,,,Virtual,Planning,
Fake meetup,,Community meetup,,"January 10, 2027 → January 11, 2027",,,Done,
,,,,,,,,
`;

describe("helpers", () => {
  it("reads Notion dates", () => {
    expect(toDay("November 12, 2026")).toBe("2026-11-12");
    expect(toDay("November 12, 2026 3:00 PM (GMT+5:30)")).toBe("2026-11-12");
    expect(toDay("Nov 2, 2026 → Nov 4, 2026")).toBe("2026-11-02");
    expect(toDay("04/30/2026")).toBe("2026-04-30");
    expect(toDay("12 Nov 2026")).toBe("2026-11-12");
    expect(toDay("2026-11-12T10:00:00.000Z")).toBe("2026-11-12");
    expect(toDay("02/30/2026")).toBe("");
    expect(toDay("soon")).toBe("");
    expect(toDay("")).toBe("");
  });

  it("parses rupee amounts to paise without floats", () => {
    expect(amountToPaise("₹1,18,000.00")).toBe(11_800_000);
    expect(amountToPaise("499")).toBe(49_900);
    expect(amountToPaise("250.5")).toBe(25_050);
    expect(amountToPaise("0.125")).toBe(13);
    expect(amountToPaise("$1,000")).toBe(100_000);
    expect(amountToPaise("Rs. 10")).toBe(1_000);
    expect(amountToPaise("0")).toBeNull();
    expect(amountToPaise("-5")).toBeNull();
    expect(amountToPaise("abc")).toBeNull();
    expect(amountToPaise("99999999")).toBeNull(); // over the int4 column limit
  });

  it("splits a contact cell into email and phone", () => {
    expect(splitContact("+91 00000 00002")).toEqual({ email: null, phone: "+910000000002" });
    expect(splitContact("b@example.test")).toEqual({ email: "b@example.test", phone: null });
    expect(splitContact("b@example.test / 00000-00003")).toEqual({ email: "b@example.test", phone: "0000000003" });
    expect(splitContact("call later")).toEqual({ email: null, phone: null });
  });
});

describe("importNotion parts 2 to 6", () => {
  let db: Db;
  let cleanup: () => void;
  const input = { clients, leads, goals, transactions, events };

  beforeAll(async () => {
    ({ db, cleanup } = await createTestDb());
  });
  afterAll(() => cleanup());

  it("dry run writes nothing but reports counts", async () => {
    const report = await importNotion(db, input, { dryRun: true });
    expect(report.leads).toMatchObject({ created: 5, skipped: 1 });
    expect(report.goals).toMatchObject({ created: 2, skipped: 1 }); // all-empty rows are dropped by the parser
    expect(report.transactions).toMatchObject({ created: 4, skipped: 2 });
    expect(report.events).toMatchObject({ created: 3, skipped: 0 });
    expect(await db.select().from(schema.deals)).toHaveLength(0);
    expect(await db.select().from(schema.goals)).toHaveLength(0);
    expect(await db.select().from(schema.ledgerEntries)).toHaveLength(0);
    expect(await db.select().from(schema.events)).toHaveLength(0);
    expect(await db.select().from(schema.expenseCategories)).toHaveLength(0);
  });

  it("imports leads as deals on new or existing companies", async () => {
    const report = await importNotion(db, input, { dryRun: false, goalMonth: "2026-04" });
    expect(report.leads).toMatchObject({ created: 5, skipped: 1 });
    expect(report.leads.warnings.join(" ")).toContain("unknown status");

    const companies = await db.select().from(schema.companies);
    // Example Co One (client import) is reused; four new companies come from leads.
    expect(companies).toHaveLength(5);
    const one = companies.find((c) => c.name === "Example Co One")!;

    const deals = await db.select().from(schema.deals);
    expect(deals).toHaveLength(5);
    const a = deals.find((d) => d.companyId === one.id)!;
    expect(a).toMatchObject({ stage: "PROPOSAL_SENT", quotationStatus: "DRAFTED", referrer: "Test Referrer", source: "Referral", currentBlock: "waiting on budget" });
    expect(a.title).toBe("Example Co One · legal");

    const prospectTwo = companies.find((c) => c.name === "Example Prospect Two")!;
    expect(prospectTwo.lifecycle).toBe("PROSPECT");
    const b = deals.find((d) => d.companyId === prospectTwo.id)!;
    expect(b).toMatchObject({ stage: "LOST", lostReason: "chose a cheaper tool" });
    expect(b.closedAt).not.toBeNull();

    // No business name: the lead's own name becomes the company, and the open lead keeps the reason as a note.
    const c = deals.find((d) => d.title === "Fake Lead C")!;
    expect(c).toMatchObject({ stage: "CONTACTED", currentBlock: "still thinking", lostReason: null });

    const four = companies.find((x) => x.name === "Example Prospect Four")!;
    expect(four.lifecycle).toBe("ACTIVE");
    expect(deals.find((d) => d.companyId === four.id)?.stage).toBe("WON");
    expect(deals.find((d) => d.title === "Example Prospect Five")?.stage).toBe("LEAD");

    expect(await db.select().from(schema.dealStageHistory)).toHaveLength(5);

    const contacts = await db.select().from(schema.contacts);
    expect(contacts.find((x) => x.companyId === one.id && x.phone)?.phone).toBe("+910000000002");
    expect(contacts.find((x) => x.companyId === prospectTwo.id)?.email).toBe("b@example.test");
  });

  it("imports goals, using --goal-month when a goal has no dates", async () => {
    const goals = await db.select().from(schema.goals);
    expect(goals).toHaveLength(3);
    expect(goals.find((g) => g.title === "Fake goal one")).toMatchObject({
      month: "2026-04",
      priority: "HIGH",
      status: "IN_PROGRESS",
      startDate: "2026-04-01",
      dueDate: "2026-04-30",
      team: "Business Development, Product Design",
      notes: "Assignee: Test Person",
    });
    expect(goals.find((g) => g.title === "Fake goal two")).toMatchObject({ month: "2026-04", priority: "LOW", status: "DONE" });
    expect(goals.find((g) => g.title === "Fake goal three")).toMatchObject({ month: "2026-04", dueDate: "2026-04-20", status: "TODO" });
  });

  it("imports transactions into the ledger in paise, keeping identical rows apart", async () => {
    const entries = await db.select().from(schema.ledgerEntries);
    expect(entries).toHaveLength(4);
    expect(entries.every((e) => e.sourceType === "IMPORT")).toBe(true);
    const [one] = await db.select().from(schema.companies).where(eq(schema.companies.name, "Example Co One"));
    expect(entries.find((e) => e.description === "Fake advance")).toMatchObject({ kind: "INCOME", amountPaise: 11_800_000, entryDate: "2026-11-12", companyId: one.id });
    expect(entries.filter((e) => e.description === "Fake subscription")).toHaveLength(2);
    expect(entries.find((e) => e.amountPaise === 25_050)?.description).toBe("Fake unknown project (Some Other Project)");
    const categories = await db.select().from(schema.expenseCategories);
    expect(categories.map((c) => c.name).sort()).toEqual(["Invoice", "Software Subscription"]);
  });

  it("imports events with mapped status and type", async () => {
    const events = await db.select().from(schema.events);
    expect(events).toHaveLength(3);
    expect(events.find((e) => e.name === "Fake redesign challenge")).toMatchObject({
      type: "IDEATHON",
      status: "CONFIRMED",
      date: "2026-12-05",
      venue: "Venue 1",
      docUrl: "https://example.test/e1",
    });
    expect(events.find((e) => e.name === "Fake module session")).toMatchObject({ type: "WORKSHOP", status: "PLANNED", date: null });
    expect(events.find((e) => e.name === "Fake meetup")).toMatchObject({ type: "MEETUP", status: "EXECUTED", date: "2027-01-10" });
  });

  it("is idempotent and never moves a lead that was already imported", async () => {
    const [deal] = await db.select().from(schema.deals).where(eq(schema.deals.title, "Fake Lead C"));
    await db.update(schema.deals).set({ stage: "DIAGNOSED" }).where(eq(schema.deals.id, deal.id));

    const report = await importNotion(db, input, { dryRun: false, goalMonth: "2026-04" });
    expect(report.leads).toMatchObject({ created: 0, skipped: 6 });
    expect(report.goals).toMatchObject({ created: 0, updated: 3 });
    expect(report.transactions).toMatchObject({ created: 0, updated: 4 });
    expect(report.events).toMatchObject({ created: 0, updated: 3 });

    expect(await db.select().from(schema.deals)).toHaveLength(5);
    expect(await db.select().from(schema.companies)).toHaveLength(5);
    expect(await db.select().from(schema.goals)).toHaveLength(3);
    expect(await db.select().from(schema.ledgerEntries)).toHaveLength(4);
    expect(await db.select().from(schema.events)).toHaveLength(3);
    const [after] = await db.select().from(schema.deals).where(eq(schema.deals.id, deal.id));
    expect(after.stage).toBe("DIAGNOSED");
  });
});
