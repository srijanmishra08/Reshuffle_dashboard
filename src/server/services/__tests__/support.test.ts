import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/server/db/client";
import type { TriageProvider } from "@/server/lib/ai/ticket-triage";
import type { MailDraft, MailProvider } from "@/server/lib/mail/provider";
import type { Storage } from "@/server/lib/storage";
import type { AuthedUser } from "@/server/session-user";
import { createTestDb } from "@/test/db";
import { createCompany } from "../companies";
import { createProject } from "../project-tasks";
import { listNotices } from "../search";
import {
  addClientReply,
  addTeamUpdate,
  createClientTicket,
  createTaskFromTicket,
  getClientTicketAudio,
  getTicket,
  getTicketAudio,
  listClientTickets,
  listTickets,
  reanalyseTicket,
  resolveTicket,
  updateTicket,
  VOICE_BUCKET,
} from "../support";

const ctx = { orgId: "default", userId: "staff-1" };
let db: Db;
let cleanup: () => void;
let companyA: string;
let companyB: string;
let projectA: string;
let projectB: string;

function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

const client = (companyId: string | null, extra: Partial<AuthedUser> = {}): AuthedUser => ({
  id: `client-${companyId}`,
  email: "client@example.test",
  name: "Client Person",
  role: "CLIENT",
  orgId: "default",
  links: { companyId, freelancerId: null, agencyId: null },
  ...extra,
});

function memoryStorage(): Storage & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    put: async (bucket, path, body) => void files.set(`${bucket}/${path}`, body),
    get: async (bucket, path) => files.get(`${bucket}/${path}`) ?? null,
    remove: async (bucket, path) => void files.delete(`${bucket}/${path}`),
  };
}

const aiSays = (answer: Awaited<ReturnType<TriageProvider["triage"]>>): TriageProvider => ({ model: "test-model", triage: vi.fn(async () => answer) });

function mailbox() {
  const sent: MailDraft[] = [];
  const provider: MailProvider = { fromEmail: "team@example.test", send: vi.fn(async (d: MailDraft) => (sent.push(d), { id: `m-${sent.length}`, threadId: null })) };
  return { provider, sent };
}

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
  companyA = must(await createCompany(db, ctx, { name: "Fake Traders" })).id;
  companyB = must(await createCompany(db, ctx, { name: "Other Dairy" })).id;
  projectA = must(await createProject(db, ctx, { companyId: companyA, name: "Alpha app" })).id;
  projectB = must(await createProject(db, ctx, { companyId: companyB, name: "Beta app" })).id;
  const now = new Date();
  await db.insert(schema.user).values([
    { id: "staff-1", name: "Dev One", email: "dev1@example.test", role: "ADMIN", createdAt: now, updatedAt: now },
    { id: "staff-2", name: "Dev Two", email: "dev2@example.test", role: "MEMBER", createdAt: now, updatedAt: now },
  ]);
});
afterAll(() => cleanup());

describe("client sends a request", () => {
  it("turns a Hinglish message into a classified ticket with an English summary", async () => {
    const ai = aiSays({ language: "HINGLISH", kind: "BUG", priority: "HIGH", title: "Payment button on billing page does nothing", summary: "Since yesterday the payment button does nothing." });
    const t = must(await createClientTicket(db, client(companyA), { message: "billing page pe payment button kaam nahi kar raha", projectId: projectA }, null, { triage: ai }));
    expect(t).toMatchObject({ number: 1, channel: "TEXT", kind: "BUG", status: "NEW", projectName: "Alpha app", title: "Payment button on billing page does nothing" });
    expect(ai.triage).toHaveBeenCalledWith({ message: "billing page pe payment button kaam nahi kar raha", clientName: "Fake Traders", projectName: "Alpha app" });
    const row = (await db.select().from(schema.supportTickets).where(eq(schema.supportTickets.id, t.id)))[0];
    expect(row).toMatchObject({ triage: "AI", triageModel: "test-model", language: "HINGLISH", priority: "HIGH", createdByEmail: "client@example.test" });
  });

  it("numbers requests consecutively and falls back to the rules without a model", async () => {
    const t = must(await createClientTicket(db, client(companyA), { message: "Please add a new report for monthly sales" }, null, { triage: null }));
    expect(t.number).toBe(2);
    expect(t.kind).toBe("NEW_FEATURE");
  });

  it("saves a voice note privately; without a transcript it waits for the team", async () => {
    const storage = memoryStorage();
    const t = must(await createClientTicket(db, client(companyA), { message: "", audioSeconds: "12" }, { bytes: Buffer.from("fake-audio"), mime: "audio/webm;codecs=opus" }, { storage, triage: null }));
    expect(t).toMatchObject({ channel: "VOICE", hasAudio: true });
    const row = (await db.select().from(schema.supportTickets).where(eq(schema.supportTickets.id, t.id)))[0];
    expect(row).toMatchObject({ triage: "PENDING", audioMime: "audio/webm", audioSeconds: 12 });
    expect(storage.files.get(`${VOICE_BUCKET}/default/${t.id}.webm`)?.toString()).toBe("fake-audio");
    expect(must(await getClientTicketAudio(db, client(companyA), t.id, storage)).bytes.toString()).toBe("fake-audio");
    // Another client cannot fetch it.
    expect((await getClientTicketAudio(db, client(companyB), t.id, storage)).ok).toBe(false);
    expect(must(await getTicketAudio(db, ctx, t.id, storage)).mime).toBe("audio/webm");
  });

  it("creates the voice bucket on first use", async () => {
    const storage = memoryStorage();
    let ready = false;
    const put = storage.put;
    storage.put = async (...args) => {
      if (!ready) throw new Error("Bucket not found");
      return put(...args);
    };
    storage.ensureBucket = vi.fn(async () => void (ready = true));
    must(await createClientTicket(db, client(companyA), { message: "voice test" }, { bytes: Buffer.from("x"), mime: "audio/mp4" }, { storage, triage: null }));
    expect(storage.ensureBucket).toHaveBeenCalledWith(VOICE_BUCKET);
  });

  it("refuses empty requests, unknown audio, another client's project, unlinked sign-ins and read-only previews", async () => {
    expect((await createClientTicket(db, client(companyA), { message: "  " }, null, { triage: null })).ok).toBe(false);
    expect((await createClientTicket(db, client(companyA), { message: "" }, { bytes: Buffer.from("x"), mime: "video/mp4" }, { triage: null })).ok).toBe(false);
    const foreign = await createClientTicket(db, client(companyA), { message: "hi", projectId: projectB }, null, { triage: null });
    expect(!foreign.ok && foreign.code).toBe("NOT_FOUND");
    expect((await createClientTicket(db, client(null), { message: "hi" }, null, { triage: null })).ok).toBe(false);
    const preview = await createClientTicket(db, client(companyA, { previewReadOnly: true }), { message: "hi" }, null, { triage: null });
    expect(!preview.ok && preview.code).toBe("FORBIDDEN");
  });

  it("shows a client only their own requests, and no internal notes", async () => {
    const other = must(await createClientTicket(db, client(companyB), { message: "Domain renewal please" }, null, { triage: null }));
    const mine = must(await listClientTickets(db, client(companyA)));
    expect(mine.tickets.some((t) => t.id === other.id)).toBe(false);
    expect(mine.projects.map((p) => p.name)).toEqual(["Alpha app"]);

    const first = mine.tickets.find((t) => t.number === 1)!;
    must(await addTeamUpdate(db, ctx, "Dev One", first.id, { body: "Looks like the gateway key expired", internal: true }));
    must(await addTeamUpdate(db, ctx, "Dev One", first.id, { body: "Looking into it now" }));
    const again = must(await listClientTickets(db, client(companyA))).tickets.find((t) => t.id === first.id)!;
    expect(again.updates.map((u) => u.body)).toContain("Looking into it now");
    expect(again.updates.map((u) => u.body)).not.toContain("Looks like the gateway key expired");
    // A public reply to a new request moves it on.
    expect(again.status).toBe("IN_PROGRESS");
  });
});

describe("team works the request", () => {
  it("lists open requests most urgent first and filters them", async () => {
    const rows = must(await listTickets(db, ctx, {}));
    expect(rows[0].priority).toBe("HIGH");
    expect(rows.every((r) => ["NEW", "IN_PROGRESS", "WAITING_CLIENT"].includes(r.status))).toBe(true);
    expect(must(await listTickets(db, ctx, { kind: "NEW_FEATURE" })).map((r) => r.number)).toEqual([2]);
    expect(must(await listTickets(db, ctx, { q: "renewal" })).map((r) => r.companyName)).toEqual(["Other Dairy"]);
    expect((await listTickets(db, ctx, { status: "NOPE" })).ok).toBe(false);
    expect(must(await listTickets(db, { orgId: "other", userId: "x" }, {}))).toEqual([]);
  });

  it("assigns to a team member, emails them, and refuses outsiders", async () => {
    const id = must(await listTickets(db, ctx, { kind: "NEW_FEATURE" }))[0].id;
    const { provider, sent } = mailbox();
    const r = must(await updateTicket(db, ctx, "Dev One", id, { assigneeId: "staff-2", priority: "URGENT", projectId: projectA }, { mail: provider }));
    expect(r.assigneeEmailed).toBe(true);
    expect(sent[0]).toMatchObject({ to: "dev2@example.test" });
    expect(sent[0].subject).toContain("[URGENT]");
    expect((await updateTicket(db, ctx, "Dev One", id, { assigneeId: "nobody" })).ok).toBe(false);
    expect((await updateTicket(db, ctx, "Dev One", id, { projectId: projectB })).ok).toBe(false);
    expect(must(await listTickets(db, ctx, { assigneeId: "staff-2" })).map((t) => t.id)).toEqual([id]);
  });

  it("puts the request on the project task board once", async () => {
    const id = must(await listTickets(db, ctx, { kind: "NEW_FEATURE" }))[0].id;
    const made = must(await createTaskFromTicket(db, ctx, "Dev One", id));
    const task = (await db.select().from(schema.projectTasks).where(eq(schema.projectTasks.id, made.taskId)))[0];
    expect(task).toMatchObject({ projectId: projectA, status: "TODO", priority: "HIGH" });
    expect(task.title).toMatch(/^#2 /);
    expect((await createTaskFromTicket(db, ctx, "Dev One", id)).ok).toBe(false);
    expect(must(await getTicket(db, ctx, id)).status).toBe("IN_PROGRESS");
  });

  it("needs a project before making a task", async () => {
    const other = must(await listTickets(db, ctx, { q: "renewal" }))[0];
    const r = await createTaskFromTicket(db, ctx, "Dev One", other.id);
    expect(!r.ok && r.code).toBe("VALIDATION");
  });

  it("re-analyses a voice note once the team typed the transcript", async () => {
    const voice = must(await listTickets(db, ctx, { status: "ALL" })).find((t) => t.channel === "VOICE" && t.triage === "PENDING")!;
    expect((await reanalyseTicket(db, ctx, voice.id, { triage: null })).ok).toBe(false);
    must(await updateTicket(db, ctx, "Dev One", voice.id, { message: "login page band ho gaya, urgent" }));
    const r = must(await reanalyseTicket(db, ctx, voice.id, { triage: null }));
    expect(r).toMatchObject({ triage: "RULES", kind: "BUG", priority: "URGENT" });
  });
});

describe("resolving tells the client", () => {
  it("resolves with a note, emails the client and shows it in the portal", async () => {
    const id = must(await listTickets(db, ctx, {})).find((t) => t.number === 1)!.id;
    expect((await resolveTicket(db, ctx, "Dev One", id, { resolution: "" })).ok).toBe(false);
    const { provider, sent } = mailbox();
    const r = must(await resolveTicket(db, ctx, "Dev One", id, { resolution: "Renewed the payment gateway key. The button works again." }, { mail: provider }));
    expect(r).toMatchObject({ status: "RESOLVED", clientEmailed: true });
    expect(sent[0]).toMatchObject({ to: "client@example.test" });
    expect(sent[0].subject).toContain("Resolved: request #1");
    expect(sent[0].body).toContain("Renewed the payment gateway key");

    const view = must(await listClientTickets(db, client(companyA))).tickets.find((t) => t.id === id)!;
    expect(view).toMatchObject({ status: "RESOLVED", resolution: "Renewed the payment gateway key. The button works again." });
    expect((await resolveTicket(db, ctx, "Dev One", id, { resolution: "again" })).ok).toBe(false);
  });

  it("still resolves when Gmail is not connected", async () => {
    const id = must(await listTickets(db, ctx, { q: "renewal" }))[0].id;
    const r = must(await resolveTicket(db, ctx, "Dev One", id, { resolution: "Domain renewed for a year." }, { mail: null }));
    expect(r).toMatchObject({ status: "RESOLVED", clientEmailed: false });
  });

  it("reopens when the client replies that it is still not fixed", async () => {
    const id = must(await listTickets(db, ctx, { status: "RESOLVED" })).find((t) => t.number === 1)!.id;
    expect((await addClientReply(db, client(companyB), id, { body: "not mine" })).ok).toBe(false);
    expect(must(await addClientReply(db, client(companyA), id, { body: "Still failing on mobile" })).status).toBe("IN_PROGRESS");
    const t = must(await getTicket(db, ctx, id));
    expect(t.status).toBe("IN_PROGRESS");
    expect(t.resolvedAt).toBeNull();
    expect(t.updates.at(-1)).toMatchObject({ authorRole: "CLIENT", statusFrom: "RESOLVED", statusTo: "IN_PROGRESS" });
  });

  it("puts new requests on the team's bell", async () => {
    must(await createClientTicket(db, client(companyA), { message: "Site is down, urgent" }, null, { triage: null }));
    const notices = must(await listNotices(db, ctx));
    const req = notices.filter((n) => n.id.startsWith("req-"));
    expect(req.length).toBeGreaterThan(0);
    expect(req.some((n) => n.kind === "Urgent client request" && n.href.startsWith("/support?open="))).toBe(true);
  });
});
