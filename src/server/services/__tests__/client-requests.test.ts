import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { schema, type Db } from "@/server/db/client";
import type { AuthedUser } from "@/server/session-user";
import { keywordClassifier, runTriage, type RequestClassifier, type Triage } from "@/server/lib/ai/classify";
import type { Storage } from "@/server/lib/storage";
import type { MailDraft, MailProvider } from "@/server/lib/mail/provider";
import { createCompany } from "../companies";
import { createProject } from "../project-tasks";
import {
  addTeamMessage,
  assignRequest,
  clientFeedback,
  clientMessage,
  createClientRequest,
  declineRequest,
  freelancerAction,
  getRequest,
  getRequestAudio,
  listClientRequests,
  listFreelancerRequests,
  listRequests,
  requestNotices,
  resolveRequest,
  retriageRequest,
  sendToTaskBoard,
  setRequestStatus,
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

const user = (role: AuthedUser["role"], links: Partial<AuthedUser["links"]> = {}, extra: Partial<AuthedUser> = {}): AuthedUser => ({
  id: `user-${role}-${links.companyId ?? links.freelancerId ?? "x"}`,
  email: `${role.toLowerCase()}@example.test`,
  name: `${role} person`,
  role,
  orgId: "default",
  links: { companyId: null, freelancerId: null, agencyId: null, ...links },
  ...extra,
});

/** A stand-in for Claude: returns a fixed triage, or throws. */
function fakeClassifier(result: Partial<Triage> | Error): RequestClassifier & { calls: number } {
  const c = {
    name: "fake-model",
    calls: 0,
    async classify(): Promise<Triage> {
      c.calls++;
      if (result instanceof Error) throw result;
      return {
        kind: "BUG",
        priority: "HIGH",
        language: "HINGLISH",
        title: "Invoice screen error",
        summary: "The invoice screen shows an error.",
        confidence: 0.9,
        questions: ["Which browser?"],
        area: "Invoices",
        ...result,
      };
    },
  };
  return c;
}

function memoryStorage(): Storage & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    put: async (bucket, path, body) => void files.set(`${bucket}/${path}`, body),
    get: async (bucket, path) => files.get(`${bucket}/${path}`) ?? null,
    remove: async (bucket, path) => void files.delete(`${bucket}/${path}`),
  };
}

let clientA: AuthedUser;
let clientB: AuthedUser;
let admin: AuthedUser;

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
  companyA = must(await createCompany(db, ctx, { name: "Fake Traders" })).id;
  companyB = must(await createCompany(db, ctx, { name: "Other Dairy" })).id;
  projectA = must(await createProject(db, ctx, { companyId: companyA, name: "Billing app" })).id;
  projectB = must(await createProject(db, ctx, { companyId: companyB, name: "Dairy app" })).id;
  await db.insert(schema.legacyFreelancers).values([
    { id: "fl-1", freelancer: "Free One", skill: "Code" },
    { id: "fl-2", freelancer: "Free Two", skill: "Code" },
  ]);
  await db.insert(schema.user).values({ id: "staff-1", name: "Staff One", email: "staff1@example.test", emailVerified: true, role: "ADMIN", orgId: "default", active: true, createdAt: new Date(), updatedAt: new Date() });
  clientA = user("CLIENT", { companyId: companyA });
  clientB = user("CLIENT", { companyId: companyB });
  admin = { ...user("ADMIN"), id: "staff-1", name: "Staff One" };
});
afterAll(() => cleanup());

describe("keyword triage", () => {
  it("files Hindi, Hinglish and English messages", async () => {
    const bug = await keywordClassifier.classify({ message: "Invoice page kaam nahi kar raha, jaldi dekho", channel: "TEXT" });
    expect(bug).toMatchObject({ kind: "BUG", priority: "URGENT", language: "HINGLISH" });
    const hindi = await keywordClassifier.classify({ message: "रिपोर्ट में नया कॉलम चाहिए", channel: "TEXT" });
    expect(hindi).toMatchObject({ kind: "FEATURE", language: "HI" });
    const change = await keywordClassifier.classify({ message: "Please change the button colour to blue", channel: "TEXT" });
    expect(change).toMatchObject({ kind: "CHANGE", priority: "MEDIUM", language: "EN" });
    const upkeep = await keywordClassifier.classify({ message: "Our domain expires next week, please renew", channel: "TEXT" });
    expect(upkeep.kind).toBe("MAINTENANCE");
    const question = await keywordClassifier.classify({ message: "How do I export the report?", channel: "TEXT" });
    expect(question.kind).toBe("QUESTION");
  });

  it("falls back to keywords when the model fails, and says why", async () => {
    const out = await runTriage({ message: "error on login", channel: "TEXT" }, fakeClassifier(new Error("overloaded")));
    expect(out).toMatchObject({ triagedBy: "KEYWORDS", fallbackReason: "overloaded" });
    expect(out.triage.kind).toBe("BUG");
  });
});

describe("client sends a request", () => {
  it("saves a text request, triages it with AI and shows it to the client", async () => {
    const classifier = fakeClassifier({});
    const view = must(await createClientRequest(db, clientA, { message: "Invoice wala page pe error aa raha hai", projectId: projectA }, { classifier, mail: null }));
    expect(classifier.calls).toBe(1);
    expect(view.ref).toMatch(/^REQ-\d+$/);
    expect(view).toMatchObject({ kind: "BUG", status: "TRIAGED", title: "Invoice screen error", channel: "TEXT", projectId: projectA });
    // The client sees their message, not the internal triage note.
    expect(view.events.map((e) => e.kind)).toEqual(["CREATED"]);
    const team = must(await getRequest(db, ctx, view.id));
    expect(team.events.map((e) => e.kind)).toEqual(["CREATED", "TRIAGED"]);
    expect(team.events[1].internal).toBe(true);
    expect(team.aiChecked).toBe(true);
    expect(team.triage).toMatchObject({ questions: ["Which browser?"], area: "Invoices" });
  });

  it("numbers requests one after another", async () => {
    const one = must(await createClientRequest(db, clientA, { message: "first" }, { classifier: keywordClassifier, mail: null }));
    const two = must(await createClientRequest(db, clientB, { message: "second" }, { classifier: keywordClassifier, mail: null }));
    expect(Number(two.ref.slice(4))).toBe(Number(one.ref.slice(4)) + 1);
  });

  it("leaves a keyword-filed request as Received for a person to check", async () => {
    const view = must(await createClientRequest(db, clientA, { message: "please add GST column" }, { classifier: keywordClassifier, mail: null }));
    expect(view.status).toBe("NEW");
    const team = must(await getRequest(db, ctx, view.id));
    expect(team.aiChecked).toBe(false);
    expect(team.triagedBy).toBe("KEYWORDS");
  });

  it("stores a voice note with its browser transcript, and only the right people can play it", async () => {
    const storage = memoryStorage();
    const audio = { body: Buffer.from("fake-audio"), mime: "audio/webm;codecs=opus" };
    const view = must(
      await createClientRequest(db, clientA, { transcript: "report download nahi ho raha", audio, audioSeconds: 12 }, { classifier: keywordClassifier, storage, mail: null })
    );
    expect(view).toMatchObject({ channel: "VOICE", hasAudio: true, transcript: "report download nahi ho raha" });
    expect([...storage.files.keys()][0]).toMatch(/^client-voice-notes\/default\/.+\.webm$/);

    expect(must(await getRequestAudio(db, clientA, view.id, storage)).body.toString()).toBe("fake-audio");
    expect((await getRequestAudio(db, clientB, view.id, storage)).ok).toBe(false);
    expect((await getRequestAudio(db, admin, view.id, storage)).ok).toBe(true);
    expect((await getRequestAudio(db, user("FREELANCER", { freelancerId: "fl-1" }), view.id, storage)).ok).toBe(false);
  });

  it("creates the bucket on the first voice note if it is missing", async () => {
    const storage = memoryStorage();
    let bucket = false;
    const put = storage.put;
    storage.put = async (...args) => {
      if (!bucket) throw new Error("Bucket not found");
      return put(...args);
    };
    storage.ensureBucket = async () => {
      bucket = true;
    };
    must(await createClientRequest(db, clientA, { audio: { body: Buffer.from("x"), mime: "audio/mp4" } }, { classifier: keywordClassifier, storage, mail: null }));
    expect(bucket).toBe(true);
    expect(storage.files.size).toBe(1);
  });

  it("refuses empty requests, odd audio, other clients' projects, team sign-ins and read-only previews", async () => {
    const deps = { classifier: keywordClassifier, storage: memoryStorage(), mail: null };
    expect(await createClientRequest(db, clientA, { message: "  " }, deps)).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await createClientRequest(db, clientA, { audio: { body: Buffer.from("x"), mime: "video/mp4" } }, deps)).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await createClientRequest(db, clientA, { message: "hi", projectId: projectB }, deps)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await createClientRequest(db, admin, { message: "hi" }, deps)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await createClientRequest(db, { ...clientA, previewReadOnly: true }, { message: "hi" }, deps)).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("limits how many requests one sign-in sends in an hour", async () => {
    const busy = user("CLIENT", { companyId: companyB }, { id: "busy-client" });
    for (let i = 0; i < 20; i++) must(await createClientRequest(db, busy, { message: `note ${i}` }, { classifier: keywordClassifier, mail: null }));
    expect(await createClientRequest(db, busy, { message: "one more" }, { classifier: keywordClassifier, mail: null })).toMatchObject({ ok: false, code: "CONFLICT" });
  });

  it("each client only lists their own company's requests", async () => {
    const a = must(await listClientRequests(db, clientA));
    expect(a.requests.length).toBeGreaterThan(0);
    expect(a.projects.map((p) => p.name)).toEqual(["Billing app"]);
    const ids = new Set(a.requests.map((r) => r.id));
    const b = must(await listClientRequests(db, clientB));
    expect(b.requests.some((r) => ids.has(r.id))).toBe(false);
  });
});

describe("the dev team works the request through to the client", () => {
  let id: string;
  const sent: MailDraft[] = [];
  const mail: MailProvider = {
    fromEmail: "studio@example.test",
    async send(draft) {
      sent.push(draft);
      return { id: `m-${sent.length}`, threadId: null };
    },
  };

  beforeAll(async () => {
    id = must(await createClientRequest(db, clientA, { message: "Login page error", projectId: projectA }, { classifier: fakeClassifier({ title: "Login error" }), mail: null })).id;
  });

  it("lists open requests for the team, with filters and a notice in the bell", async () => {
    const list = must(await listRequests(db, ctx, {}));
    expect(list.requests.find((r) => r.id === id)).toMatchObject({ companyName: "Fake Traders", projectName: "Billing app", status: "TRIAGED", assignee: null });
    const ref = list.requests.find((r) => r.id === id)!.ref;
    expect(must(await listRequests(db, ctx, { q: ref })).requests.map((r) => r.id)).toEqual([id]);
    expect(must(await listRequests(db, ctx, { kind: "BUG", companyId: companyB })).requests.every((r) => r.companyId === companyB)).toBe(true);
    expect((await requestNotices(db, "default")).some((n) => n.id === id)).toBe(true);
    expect((await listRequests(db, ctx, { status: "NOPE" })).ok).toBe(false);
  });

  it("corrects the triage and re-runs AI triage", async () => {
    const edited = must(await updateRequest(db, admin, id, { priority: "URGENT", title: "Login fails for all users" }));
    expect(edited).toMatchObject({ priority: "URGENT", title: "Login fails for all users" });
    expect((await updateRequest(db, admin, id, { projectId: projectB })).ok).toBe(false);
    expect(must(await listRequests(db, ctx, {})).requests[0].priority).toBe("URGENT");
    const again = must(await retriageRequest(db, admin, id, { classifier: fakeClassifier({ priority: "HIGH" }) }));
    expect(again.priority).toBe("HIGH");
    expect(again.events.filter((e) => e.kind === "TRIAGED")).toHaveLength(2);
  });

  it("assigns a freelancer, puts it on the task board and keeps the two in step", async () => {
    expect((await assignRequest(db, admin, id, { assigneeFreelancerId: "nobody" })).ok).toBe(false);
    expect((await assignRequest(db, admin, id, { assigneeFreelancerId: "fl-1", assigneeUserId: "staff-1" })).ok).toBe(false);
    const assigned = must(await assignRequest(db, admin, id, { assigneeFreelancerId: "fl-1" }));
    expect(assigned).toMatchObject({ status: "ASSIGNED", assignee: "Free One" });

    const onBoard = must(await sendToTaskBoard(db, admin, id, {}));
    expect(onBoard.taskId).toBeTruthy();
    const task = (await db.select().from(schema.projectTasks).where(eq(schema.projectTasks.id, onBoard.taskId!)))[0];
    expect(task).toMatchObject({ projectId: projectA, assigneeId: "fl-1", status: "TODO", priority: "HIGH" });
    expect(task.title).toMatch(/^REQ-\d+: /);
    expect((await sendToTaskBoard(db, admin, id, {})).ok).toBe(false);

    // The client never sees who it went to.
    const client = must(await listClientRequests(db, clientA)).requests.find((r) => r.id === id)!;
    expect(client.status).toBe("ASSIGNED");
    expect(JSON.stringify(client)).not.toContain("Free One");
  });

  it("the freelancer sees only their requests, starts work and resolves it; the client is told", async () => {
    const fl1 = user("FREELANCER", { freelancerId: "fl-1" });
    const fl2 = user("FREELANCER", { freelancerId: "fl-2" });
    expect(must(await listFreelancerRequests(db, fl1)).map((r) => r.id)).toContain(id);
    expect(must(await listFreelancerRequests(db, fl2)).map((r) => r.id)).not.toContain(id);
    expect((await freelancerAction(db, fl2, id, { action: "start" })).ok).toBe(false);

    expect(must(await freelancerAction(db, fl1, id, { action: "start" })).status).toBe("IN_PROGRESS");
    must(await freelancerAction(db, fl1, id, { action: "message", body: "Looking into it now" }, { mail: null }));
    expect((await freelancerAction(db, fl1, id, { action: "resolve", resolution: "" })).ok).toBe(false);
    expect(must(await freelancerAction(db, fl1, id, { action: "resolve", resolution: "Fixed the session cookie. Please try again." }, { mail })).status).toBe("RESOLVED");

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("client@example.test");
    expect(sent[0].subject).toMatch(/^REQ-\d+: We have resolved it$/);
    expect(sent[0].body).toContain("Fixed the session cookie");

    // The linked task is completed too.
    const detail = must(await getRequest(db, ctx, id));
    const task = (await db.select().from(schema.projectTasks).where(eq(schema.projectTasks.id, detail.taskId!)))[0];
    expect(task.status).toBe("COMPLETED");

    const client = must(await listClientRequests(db, clientA)).requests.find((r) => r.id === id)!;
    expect(client).toMatchObject({ status: "RESOLVED", resolution: "Fixed the session cookie. Please try again." });
    expect(client.events.find((e) => e.kind === "RESOLVED")?.author).toBe("Reshuffle team");
  });

  it("the client says it is still broken (reopened), then confirms the fix (closed)", async () => {
    expect((await clientFeedback(db, clientB, id, { fixed: true })).ok).toBe(false);
    expect((await clientFeedback(db, clientA, id, { fixed: false, body: "" })).ok).toBe(false);
    const reopened = must(await clientFeedback(db, clientA, id, { fixed: false, body: "Still fails on my phone" }));
    expect(reopened.status).toBe("ASSIGNED");
    expect((await clientFeedback(db, clientA, id, { fixed: true })).ok).toBe(false);

    must(await setRequestStatus(db, admin, id, { status: "IN_PROGRESS" }));
    expect((await setRequestStatus(db, admin, id, { status: "CLOSED" })).ok).toBe(false);
    expect((await setRequestStatus(db, admin, id, { status: "NEW" })).ok).toBe(false);
    must(await resolveRequest(db, admin, id, { resolution: "Fixed on mobile as well." }, { mail: null }));
    const closed = must(await clientFeedback(db, clientA, id, { fixed: true }));
    expect(closed.status).toBe("CLOSED");
    expect((await clientMessage(db, clientA, id, { body: "thanks" })).ok).toBe(false);
  });

  it("keeps internal notes from the client and emails only real replies", async () => {
    const other = must(await createClientRequest(db, clientA, { message: "Need a WhatsApp integration" }, { classifier: fakeClassifier({ kind: "FEATURE" }), mail: null })).id;
    const before = sent.length;
    must(await addTeamMessage(db, admin, other, { body: "Quote this as a new module", internal: true }, { mail }));
    must(await addTeamMessage(db, admin, other, { body: "We will send a quote this week", internal: false }, { mail }));
    expect(sent.length).toBe(before + 1);
    const client = must(await listClientRequests(db, clientA)).requests.find((r) => r.id === other)!;
    expect(client.events.map((e) => e.body)).toContain("We will send a quote this week");
    expect(client.events.map((e) => e.body)).not.toContain("Quote this as a new module");

    must(await clientMessage(db, clientA, other, { body: "Okay, thank you" }));
    const declined = must(await declineRequest(db, admin, other, { reason: "This needs a separate scope; we sent a quote." }, { mail: null }));
    expect(declined.status).toBe("DECLINED");
    expect((await declineRequest(db, admin, other, { reason: "again" }, { mail: null })).ok).toBe(false);
  });

  it("refuses requests from another organisation", async () => {
    expect((await getRequest(db, { orgId: "other", userId: "x" }, id)).ok).toBe(false);
    expect((await resolveRequest(db, { ...admin, orgId: "other" }, id, { resolution: "x" })).ok).toBe(false);
  });
});
