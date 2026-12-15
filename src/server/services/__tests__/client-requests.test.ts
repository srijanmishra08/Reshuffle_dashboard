import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { schema, type Db } from "@/server/db/client";
import type { TriageResult } from "@/lib/schemas/client-requests";
import type { Triager } from "@/server/lib/ai/triage";
import type { Transcriber } from "@/server/lib/ai/transcribe";
import type { MailDraft, MailProvider } from "@/server/lib/mail/provider";
import type { Storage } from "@/server/lib/storage";
import type { AuthedUser } from "@/server/session-user";
import { createCompany } from "../companies";
import { createProject } from "../project-tasks";
import { listNotices } from "../search";
import {
  addRequestNote,
  countOpenRequests,
  createTaskFromRequest,
  getClientRequestAudio,
  getRequest,
  getRequestAudio,
  listClientRequests,
  listRequests,
  normaliseAudioMime,
  processRequest,
  replyToClientRequest,
  retriageRequest,
  retryPendingTriage,
  submitClientRequest,
  updateRequest,
} from "../client-requests";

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

const client = (companyId: string, extra: Partial<AuthedUser> = {}): AuthedUser => ({
  id: `client-${companyId}`,
  email: `client-${companyId}@example.test`,
  name: "Client Person",
  role: "CLIENT",
  orgId: "default",
  links: { companyId, freelancerId: null, agencyId: null },
  ...extra,
});

function memoryStorage(failFirstPut = false): Storage & { files: Map<string, Buffer>; buckets: string[] } {
  const files = new Map<string, Buffer>();
  const buckets: string[] = [];
  let mustFail = failFirstPut;
  return {
    files,
    buckets,
    async put(bucket, path, body) {
      if (mustFail) {
        mustFail = false;
        throw new Error("Bucket not found");
      }
      files.set(`${bucket}/${path}`, body);
    },
    async get(bucket, path) {
      return files.get(`${bucket}/${path}`) ?? null;
    },
    async remove(bucket, path) {
      files.delete(`${bucket}/${path}`);
    },
    async createBucket(bucket) {
      buckets.push(bucket);
    },
  };
}

const triageResult = (over: Partial<TriageResult> = {}): TriageResult => ({
  type: "BUG",
  priority: "HIGH",
  language: "hinglish",
  title: "Invoice download fails on billing page",
  summary: "The client cannot download invoices from the billing page since yesterday.",
  affected_area: "Billing",
  steps_to_reproduce: ["Open billing", "Click download on an invoice"],
  expected_result: "The PDF downloads",
  acceptance_criteria: ["Invoice PDF downloads from billing"],
  client_acknowledgement: "Samajh gaye: billing page pe invoice download nahi ho raha. Team dekh rahi hai.",
  english_translation: "Invoice download is not working on the billing page.",
  ...over,
});

type Seen = { typedText: string | null; transcript: string | null; modules: string[] };
function fakeTriager(result: TriageResult | Error, seen: Seen[] = []): Triager {
  return {
    model: "test-model",
    async triage(input) {
      seen.push({ typedText: input.typedText, transcript: input.transcript, modules: input.modules });
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

function fakeMail(sent: MailDraft[]): MailProvider {
  return {
    fromEmail: "team@example.test",
    async send(draft) {
      sent.push(draft);
      return { id: `gm-${sent.length}`, threadId: null };
    },
  };
}

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
  companyA = must(await createCompany(db, ctx, { name: "Fake Traders" })).id;
  companyB = must(await createCompany(db, ctx, { name: "Other Dairy" })).id;
  projectA = must(await createProject(db, ctx, { companyId: companyA, name: "Alpha app" })).id;
  projectB = must(await createProject(db, ctx, { companyId: companyB, name: "Beta app" })).id;
  await db.insert(schema.legacyFreelancers).values({ id: "fl-1", freelancer: "Dev One", skill: "Code" });
  const now = new Date();
  await db.insert(schema.user).values([
    { id: "staff-1", name: "Team Lead", email: "lead@example.test", role: "MANAGER", orgId: "default", active: true, createdAt: now, updatedAt: now },
    { id: `client-${companyA}`, name: "Client Person", email: "client-a@example.test", role: "CLIENT", orgId: "default", active: true, createdAt: now, updatedAt: now },
  ]);
});
afterAll(() => cleanup());

describe("submitting a request", () => {
  it("needs a message or a voice note", async () => {
    const r = await submitClientRequest(db, client(companyA), { text: "   " }, null);
    expect(!r.ok && r.code).toBe("VALIDATION");
  });

  it("refuses a project of another client, a read-only preview and a sign-in without a client", async () => {
    expect((await submitClientRequest(db, client(companyA), { text: "Hello", projectId: projectB }, null)).ok).toBe(false);
    const preview = await submitClientRequest(db, client(companyA, { previewReadOnly: true }), { text: "Hello" }, null);
    expect(!preview.ok && preview.code).toBe("FORBIDDEN");
    const unlinked = await submitClientRequest(db, { ...client(companyA), links: { companyId: null, freelancerId: null, agencyId: null } }, { text: "Hello" }, null);
    expect(!unlinked.ok && unlinked.code).toBe("NOT_FOUND");
  });

  it("saves a typed request at once with a placeholder title", async () => {
    const r = must(await submitClientRequest(db, client(companyA), { text: "Billing page pe invoice download nahi ho raha", projectId: projectA }, null));
    expect(r).toMatchObject({ channel: "TEXT", status: "NEW", title: "Billing page pe invoice download nahi ho raha", projectName: "Alpha app", hasAudio: false });
  });

  it("refuses unsupported or oversized audio", async () => {
    const bad = await submitClientRequest(db, client(companyA), {}, { bytes: Buffer.from("x"), mime: "video/mp4" });
    expect(!bad.ok && bad.error).toMatch(/format/);
    const big = await submitClientRequest(db, client(companyA), {}, { bytes: Buffer.alloc(5 * 1024 * 1024), mime: "audio/webm" });
    expect(!big.ok && big.error).toMatch(/too long/);
  });

  it("stores a voice note, creating the bucket the first time", async () => {
    const storage = memoryStorage(true);
    const r = must(
      await submitClientRequest(
        db,
        client(companyA),
        { audioSeconds: "12", browserTranscript: "login nahi ho raha" },
        { bytes: Buffer.from("OggS-fake"), mime: "audio/webm;codecs=opus" },
        { storage }
      )
    );
    expect(r).toMatchObject({ channel: "VOICE", hasAudio: true, audioSeconds: 12, transcript: "login nahi ho raha", title: "login nahi ho raha" });
    expect(storage.buckets).toEqual(["client-voice-notes"]);
    expect([...storage.files.keys()][0]).toMatch(/^client-voice-notes\/default\/.+\.webm$/);
    expect(must(await getClientRequestAudio(db, client(companyA), r.id, storage)).mime).toBe("audio/webm");
    expect(must(await getRequestAudio(db, ctx, r.id, storage)).bytes.toString()).toBe("OggS-fake");
    // Another client cannot play it.
    expect((await getClientRequestAudio(db, client(companyB), r.id, storage)).ok).toBe(false);
  });

  it("normalises audio types", () => {
    expect(normaliseAudioMime("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normaliseAudioMime("AUDIO/MP4")).toBe("audio/mp4");
    expect(normaliseAudioMime("text/html")).toBeNull();
  });
});

describe("transcription and triage", () => {
  it("fills the ticket from AI triage, posts the acknowledgement and emails the team", async () => {
    const created = must(await submitClientRequest(db, client(companyA), { text: "Invoice download nahi ho raha" }, null));
    const seen: Seen[] = [];
    const sent: MailDraft[] = [];
    await db.insert(schema.mailConnections).values({ orgId: "default", email: "team@example.test", refreshTokenEnc: "v1:a:b:c" });
    const r = must(await processRequest(db, "default", created.id, { triager: fakeTriager(triageResult(), seen), transcriber: null, notifyTeam: true, mailProvider: fakeMail(sent) }));
    await db.delete(schema.mailConnections).where(eq(schema.mailConnections.orgId, "default"));
    expect(r).toMatchObject({ aiStatus: "DONE", type: "BUG", priority: "HIGH", language: "hinglish", title: "Invoice download fails on billing page", aiModel: "test-model" });
    expect(seen[0].typedText).toBe("Invoice download nahi ho raha");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("team@example.test");
    expect(sent[0].subject).toContain("Invoice download fails");

    const mine = must(await listClientRequests(db, client(companyA))).find((x) => x.id === created.id)!;
    expect(mine.updates.map((u) => u.body)).toEqual([triageResult().client_acknowledgement]);
    expect(mine.updates[0].authorName).toBe("Reshuffle");
  });

  it("uses the server transcript for a voice note", async () => {
    const storage = memoryStorage();
    const created = must(await submitClientRequest(db, client(companyA), {}, { bytes: Buffer.from("audio"), mime: "audio/mp4" }, { storage }));
    const transcriber: Transcriber = { transcribe: async () => "Report page bahut slow hai" };
    const seen: Seen[] = [];
    const r = must(await processRequest(db, "default", created.id, { storage, transcriber, triager: fakeTriager(triageResult({ type: "MAINTENANCE" }), seen) }));
    expect(r).toMatchObject({ transcript: "Report page bahut slow hai", transcriptSource: "SERVER", type: "MAINTENANCE" });
    expect(seen[0].transcript).toBe("Report page bahut slow hai");
  });

  it("marks requests as skipped without an AI key and as failed when triage throws", async () => {
    const a = must(await submitClientRequest(db, client(companyA), { text: "one" }, null));
    expect(must(await processRequest(db, "default", a.id, { triager: null, transcriber: null }))).toMatchObject({ aiStatus: "SKIPPED" });
    const b = must(await submitClientRequest(db, client(companyA), { text: "two" }, null));
    expect(must(await processRequest(db, "default", b.id, { triager: fakeTriager(new Error("boom")), transcriber: null }))).toMatchObject({ aiStatus: "FAILED", aiError: "boom" });
    expect(must(await retriageRequest(db, ctx, b.id, { triager: fakeTriager(triageResult()), transcriber: null })).aiStatus).toBe("DONE");
    const noKey = await retriageRequest(db, ctx, b.id, { triager: null });
    expect(!noKey.ok && noKey.code).toBe("CONFLICT");
  });

  it("cannot triage a voice note with no transcript", async () => {
    const storage = memoryStorage();
    const created = must(await submitClientRequest(db, client(companyA), {}, { bytes: Buffer.from("audio"), mime: "audio/webm" }, { storage }));
    expect(must(await processRequest(db, "default", created.id, { storage, transcriber: null, triager: fakeTriager(triageResult()) }))).toMatchObject({ aiStatus: "FAILED" });
  });

  it("the cron retries triage that never ran", async () => {
    const created = must(await submitClientRequest(db, client(companyB), { text: "stuck" }, null));
    const later = new Date(Date.now() + 60 * 60 * 1000);
    let rounds = 0;
    while ((await retryPendingTriage(db, { triager: fakeTriager(triageResult()), transcriber: null }, later)) > 0 && rounds < 10) rounds += 1;
    const rows = await db.select({ aiStatus: schema.clientRequests.aiStatus }).from(schema.clientRequests).where(eq(schema.clientRequests.id, created.id));
    expect(rows[0].aiStatus).toBe("DONE");
  });
});

describe("the team works a request and the client sees it", () => {
  let id: string;

  beforeAll(async () => {
    id = must(await submitClientRequest(db, client(companyA), { text: "Need a WhatsApp share button", projectId: projectA }, null)).id;
    await processRequest(db, "default", id, { triager: fakeTriager(triageResult({ type: "FEATURE", priority: "NORMAL", title: "Add WhatsApp share button" })), transcriber: null });
  });

  it("lists open requests for the team, most urgent first, and counts them", async () => {
    const rows = must(await listRequests(db, ctx, {}));
    expect(rows.find((r) => r.id === id)).toMatchObject({ companyName: "Fake Traders", projectName: "Alpha app", type: "FEATURE", status: "NEW" });
    expect(rows[0].priority).toBe("HIGH");
    const counts = await countOpenRequests(db, "default");
    expect(counts.open).toBeGreaterThan(0);
    expect(counts.new).toBeGreaterThan(0);
    expect(must(await listRequests(db, ctx, { q: "whatsapp" })).map((r) => r.id)).toEqual([id]);
    expect(must(await listRequests(db, { orgId: "other", userId: "x" }, {}))).toEqual([]);
  });

  it("shows new requests in the bell", async () => {
    const notices = must(await listNotices(db, ctx));
    expect(notices.some((n) => n.id === `req-${id}` && n.href === `/requests?open=${id}`)).toBe(true);
  });

  it("refuses a non-member as owner and a project of another client", async () => {
    expect((await updateRequest(db, ctx, "Team Lead", id, { assigneeUserId: "nobody" })).ok).toBe(false);
    expect((await updateRequest(db, ctx, "Team Lead", id, { projectId: projectB })).ok).toBe(false);
    expect((await updateRequest(db, ctx, "Team Lead", id, {})).ok).toBe(false);
    expect(must(await updateRequest(db, ctx, "Team Lead", id, { assigneeUserId: "staff-1", priority: "HIGH" })).status).toBe("NEW");
  });

  it("creates a task on the project board and acknowledges the request", async () => {
    const r = must(await createTaskFromRequest(db, ctx, "Team Lead", id, { assigneeId: "fl-1" }));
    const task = (await db.select().from(schema.projectTasks).where(eq(schema.projectTasks.id, r.taskId)))[0];
    expect(task).toMatchObject({ projectId: projectA, assigneeId: "fl-1", status: "TODO", priority: "HIGH" });
    expect(task.title).toBe("[New feature] Add WhatsApp share button");
    expect(task.description).toContain("Done when:");
    const detail = must(await getRequest(db, ctx, id));
    expect(detail).toMatchObject({ status: "ACKNOWLEDGED", task: { id: r.taskId, assigneeName: "Dev One" }, assignee: { name: "Team Lead" } });
    expect((await createTaskFromRequest(db, ctx, "Team Lead", id, {})).ok).toBe(false);
  });

  it("keeps internal notes from the client and emails public ones", async () => {
    const sent: MailDraft[] = [];
    await db.insert(schema.mailConnections).values({ orgId: "default", email: "team@example.test", refreshTokenEnc: "v1:a:b:c" });
    expect(must(await addRequestNote(db, ctx, "Team Lead", id, { body: "Needs the API key from them", internal: true }, { mailProvider: fakeMail(sent) })).emailed).toBe(false);
    expect(must(await updateRequest(db, ctx, "Team Lead", id, { status: "IN_PROGRESS", note: "Started on this today" }, { mailProvider: fakeMail(sent) })).emailed).toBe(true);
    await db.delete(schema.mailConnections).where(eq(schema.mailConnections.orgId, "default"));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("client-a@example.test");
    expect(sent[0].body).toContain("In progress");

    const mine = must(await listClientRequests(db, client(companyA))).find((x) => x.id === id)!;
    const bodies = mine.updates.map((u) => u.body);
    expect(bodies).toContain("Started on this today");
    expect(bodies).not.toContain("Needs the API key from them");
    expect(mine.updates.every((u) => u.authorRole === "CLIENT" || u.authorName === "Reshuffle")).toBe(true);
    // The team sees both.
    expect(must(await getRequest(db, ctx, id)).updates.some((u) => u.internal)).toBe(true);
  });

  it("needs a public note to resolve, then the client can reopen it", async () => {
    expect((await updateRequest(db, ctx, "Team Lead", id, { status: "RESOLVED" })).ok).toBe(false);
    expect((await updateRequest(db, ctx, "Team Lead", id, { status: "RESOLVED", note: "Done", internal: true })).ok).toBe(false);
    must(await updateRequest(db, ctx, "Team Lead", id, { status: "RESOLVED", note: "The share button is live on the order page." }, { mailProvider: null }));
    let mine = must(await listClientRequests(db, client(companyA))).find((x) => x.id === id)!;
    expect(mine).toMatchObject({ status: "RESOLVED", resolutionNote: "The share button is live on the order page." });

    // Another client cannot reply to it.
    expect((await replyToClientRequest(db, client(companyB), id, { body: "hi" })).ok).toBe(false);
    expect(must(await replyToClientRequest(db, client(companyA), id, { body: "Button dikh nahi raha", reopen: true })).reopened).toBe(true);
    mine = must(await listClientRequests(db, client(companyA))).find((x) => x.id === id)!;
    expect(mine.status).toBe("ACKNOWLEDGED");
    expect(mine.updates.at(-1)).toMatchObject({ authorRole: "CLIENT", body: "Button dikh nahi raha", toStatus: "ACKNOWLEDGED" });
  });

  it("another client's list never includes this request", async () => {
    expect(must(await listClientRequests(db, client(companyB))).some((r) => r.id === id)).toBe(false);
  });
});
