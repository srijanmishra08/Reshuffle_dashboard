import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { schema, type Db } from "@/server/db/client";
import type { AuthedUser } from "@/server/session-user";
import type { Storage } from "@/server/lib/storage";
import type { MailProvider } from "@/server/lib/mail/provider";
import { guessTriage, triageRequest, type Triager } from "@/server/lib/ai/triage";
import { createCompany } from "../companies";
import { createProject } from "../project-tasks";
import {
  addRequestNote,
  createClientRequest,
  getRequest,
  listClientRequests,
  listRequests,
  markClientRequestsSeen,
  normaliseAudioType,
  replyToClientRequest,
  requestAudio,
  resolveRequest,
  retriageRequest,
  runTriage,
  sendRequestToBoard,
  updateRequest,
} from "../client-requests";
import { listNotices } from "../search";

const ctx = { orgId: "default", userId: "dev-1" };
let db: Db;
let cleanup: () => void;
let companyA: string;
let companyB: string;
let projectA: string;
let projectB: string;

const files = new Map<string, Buffer>();
const storage: Storage = {
  put: async (bucket, path, body) => void files.set(`${bucket}/${path}`, body),
  get: async (bucket, path) => files.get(`${bucket}/${path}`) ?? null,
  remove: async (bucket, path) => void files.delete(`${bucket}/${path}`),
};

function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

const client = (companyId: string | null, extra: Partial<AuthedUser> = {}): AuthedUser => ({
  id: "client-user",
  email: "client@example.test",
  name: "Client Person",
  role: "CLIENT",
  orgId: "default",
  links: { companyId, freelancerId: null, agencyId: null },
  ...extra,
});

const fakeTriager: Triager = async () => ({
  model: "test-model",
  result: {
    kind: "BUG",
    priority: "URGENT",
    language: "hinglish",
    title: "Checkout button does nothing",
    summary: "On the order page the checkout button does not respond since yesterday.",
    area: "Checkout",
    steps: ["Open the order page", "Press checkout"],
    acceptance: ["Checkout opens the payment screen"],
    reply: "Samajh gaye, checkout button kaam nahi kar raha. Team dekh rahi hai.",
  },
});

beforeAll(async () => {
  ({ db, cleanup } = await createTestDb());
  companyA = must(await createCompany(db, ctx, { name: "Fake Traders" })).id;
  companyB = must(await createCompany(db, ctx, { name: "Other Dairy" })).id;
  projectA = must(await createProject(db, ctx, { companyId: companyA, name: "Alpha app" })).id;
  projectB = must(await createProject(db, ctx, { companyId: companyB, name: "Beta app" })).id;
  const now = new Date();
  await db.insert(schema.user).values([
    { id: "dev-1", name: "Dev One", email: "dev@example.test", role: "MEMBER", createdAt: now, updatedAt: now },
    { id: "client-user", name: "Client Person", email: "client@example.test", role: "CLIENT", createdAt: now, updatedAt: now },
  ]);
});
afterAll(() => cleanup());

describe("triage", () => {
  it("guesses a type from Hindi, Hinglish and English keywords", () => {
    const base = { channel: "TEXT" as const, clientName: "", projects: [] };
    expect(guessTriage({ ...base, body: "Login page pe error aa raha hai", transcript: "" }).kind).toBe("BUG");
    expect(guessTriage({ ...base, body: "", transcript: "बिलिंग पेज काम नहीं कर रहा" })).toMatchObject({ kind: "BUG", language: "hi" });
    expect(guessTriage({ ...base, body: "Hume ek naya report chahiye", transcript: "" }).kind).toBe("FEATURE");
    expect(guessTriage({ ...base, body: "Please renew the domain", transcript: "" }).kind).toBe("MAINTENANCE");
  });

  it("falls back to the guess when no AI is configured or the call fails", async () => {
    const input = { body: "Button broken, urgent", transcript: "", channel: "TEXT" as const, clientName: "X", projects: [] };
    expect(await triageRequest(input, null)).toMatchObject({ status: "SKIPPED", result: { kind: "BUG", priority: "HIGH" } });
    const failing: Triager = async () => {
      throw new Error("boom");
    };
    expect(await triageRequest(input, failing)).toMatchObject({ status: "FAILED", error: "boom", result: { kind: "BUG" } });
  });

  it("accepts browser audio types and refuses others", () => {
    expect(normaliseAudioType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normaliseAudioType("video/mp4")).toBeNull();
  });
});

describe("client requests", () => {
  let textId: string;
  let voiceId: string;

  it("saves a typed request for the client's own company", async () => {
    const created = must(await createClientRequest(db, client(companyA), { body: "Checkout button kaam nahi kar raha", projectId: projectA }, null, storage));
    textId = created.id;
    expect(created).toMatchObject({ channel: "TEXT", status: "NEW", kind: "BUG", hasAudio: false });
  });

  it("saves a voice note privately with what the browser heard", async () => {
    const audio = { bytes: Buffer.from("fake-audio-bytes"), type: "audio/webm;codecs=opus" };
    const created = must(await createClientRequest(db, client(companyA), { transcript: "naya report chahiye", audioSeconds: "12" }, audio, storage));
    voiceId = created.id;
    expect(created).toMatchObject({ channel: "VOICE", hasAudio: true });
    expect([...files.keys()]).toContain(`client-requests/default/${voiceId}.webm`);
    const played = must(await requestAudio(db, ctx, voiceId, storage));
    expect(played.type).toBe("audio/webm");
    expect(played.bytes.toString()).toBe("fake-audio-bytes");
  });

  it("refuses empty messages, other clients' projects, read-only previews and unlinked sign-ins", async () => {
    expect(await createClientRequest(db, client(companyA), { body: "  " }, null, storage)).toMatchObject({ ok: false, code: "VALIDATION" });
    expect(await createClientRequest(db, client(companyA), { body: "hi", projectId: projectB }, null, storage)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await createClientRequest(db, client(companyA, { previewReadOnly: true }), { body: "hi" }, null, storage)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(await createClientRequest(db, client(null), { body: "hi" }, null, storage)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    const bad = { bytes: Buffer.from("x"), type: "application/pdf" };
    expect(await createClientRequest(db, client(companyA), {}, bad, storage)).toMatchObject({ ok: false, code: "VALIDATION" });
  });

  it("stores the AI reading and shows its reply to the client as an update", async () => {
    expect(must(await runTriage(db, "default", textId, fakeTriager))).toEqual({ status: "DONE" });
    const detail = must(await getRequest(db, ctx, textId));
    expect(detail).toMatchObject({ kind: "BUG", priority: "URGENT", title: "Checkout button does nothing", aiStatus: "DONE", aiModel: "test-model", language: "hinglish" });
    expect(detail.aiDetails?.steps).toHaveLength(2);

    const mine = must(await listClientRequests(db, client(companyA)));
    const text = mine.find((r) => r.id === textId)!;
    expect(text.reply).toContain("Samajh gaye");
    expect(text.hasUpdate).toBe(true);
    must(await markClientRequestsSeen(db, client(companyA)));
    expect(must(await listClientRequests(db, client(companyA))).find((r) => r.id === textId)!.hasUpdate).toBe(false);
  });

  it("keeps the request and records why when the AI fails", async () => {
    const failing: Triager = async () => {
      throw new Error("timeout");
    };
    must(await retriageRequest(db, ctx, voiceId, failing));
    const detail = must(await getRequest(db, ctx, voiceId));
    expect(detail).toMatchObject({ aiStatus: "FAILED", aiError: "timeout", kind: "FEATURE" });
  });

  it("puts urgent and unseen requests on the team's bell", async () => {
    const notices = must(await listNotices(db, ctx));
    expect(notices.filter((n) => n.id.startsWith("req-")).map((n) => n.href)).toEqual(expect.arrayContaining([`/requests?open=${textId}`, `/requests?open=${voiceId}`]));
  });

  it("lets the team assign, note, send to the task board and resolve; the client sees only public steps", async () => {
    const assigned = must(await updateRequest(db, ctx, "Dev One", textId, { assigneeUserId: "dev-1" }));
    expect(assigned).toMatchObject({ status: "TRIAGED", assigneeName: "Dev One" });
    expect(await updateRequest(db, ctx, "Dev One", textId, { assigneeUserId: "client-user" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await updateRequest(db, ctx, "Dev One", textId, { projectId: projectB })).toMatchObject({ ok: false, code: "NOT_FOUND" });

    must(await addRequestNote(db, ctx, "Dev One", textId, { body: "Stack trace points to the payment SDK", public: false }));
    must(await addRequestNote(db, ctx, "Dev One", textId, { body: "We found the cause and are fixing it.", public: true }));

    const onBoard = must(await sendRequestToBoard(db, ctx, "Dev One", textId, {}));
    expect(onBoard.status).toBe("IN_PROGRESS");
    const task = (await db.select().from(schema.projectTasks).where(eq(schema.projectTasks.id, onBoard.taskId!)))[0];
    expect(task).toMatchObject({ projectId: projectA, title: "[Bug] Checkout button does nothing", priority: "HIGH", status: "TODO" });
    expect(task.description).toContain("Steps to reproduce");
    expect(await sendRequestToBoard(db, ctx, "Dev One", textId, {})).toMatchObject({ ok: false, code: "CONFLICT" });

    const provider: MailProvider = { fromEmail: "team@example.test", send: vi.fn(async () => ({ id: "gm-1", threadId: null })) };
    const resolved = must(await resolveRequest(db, ctx, "Dev One", textId, { note: "Fixed: checkout opens the payment screen again." }, { provider }));
    expect(resolved).toMatchObject({ status: "RESOLVED", resolutionNote: "Fixed: checkout opens the payment screen again.", email: { sent: true, to: "client@example.test" } });
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await resolveRequest(db, ctx, "Dev One", textId, { note: "again" }, { provider })).toMatchObject({ ok: false, code: "CONFLICT" });

    const seen = must(await listClientRequests(db, client(companyA))).find((r) => r.id === textId)!;
    expect(seen).toMatchObject({ status: "RESOLVED", hasUpdate: true });
    const bodies = seen.events.map((e) => e.body);
    expect(bodies).toContain("We found the cause and are fixing it.");
    expect(bodies).not.toContain("Stack trace points to the payment SDK");
    expect(seen.events.some((e) => e.type === "ASSIGNED" || e.type === "TASK")).toBe(false);
  });

  it("lets the client reopen with a reason, then confirm once fixed", async () => {
    expect(await replyToClientRequest(db, client(companyA), textId, { action: "REOPEN" })).toMatchObject({ ok: false, code: "VALIDATION" });
    must(await replyToClientRequest(db, client(companyA), textId, { action: "REOPEN", body: "Still fails on mobile" }));
    expect(must(await getRequest(db, ctx, textId)).status).toBe("IN_PROGRESS");
    expect(await replyToClientRequest(db, client(companyA), textId, { action: "CONFIRM" })).toMatchObject({ ok: false, code: "CONFLICT" });

    must(await resolveRequest(db, ctx, "Dev One", textId, { note: "Fixed on mobile too.", notify: false }));
    must(await replyToClientRequest(db, client(companyA), textId, { action: "CONFIRM", body: "Works now, thanks" }));
    expect(must(await getRequest(db, ctx, textId)).status).toBe("CLOSED");
  });

  it("keeps companies and organisations apart", async () => {
    expect(must(await listClientRequests(db, client(companyB)))).toHaveLength(0);
    expect(await replyToClientRequest(db, client(companyB), voiceId, { action: "COMMENT", body: "hi" })).toMatchObject({ ok: false, code: "NOT_FOUND" });
    const other = { orgId: "other", userId: "x" };
    expect(await getRequest(db, other, textId)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(must(await listRequests(db, other, { status: "ALL" })).rows).toHaveLength(0);
  });

  it("lists and filters for the team", async () => {
    const open = must(await listRequests(db, ctx, {}));
    expect(open.rows.map((r) => r.id)).toEqual([voiceId]);
    const all = must(await listRequests(db, ctx, { status: "ALL", q: "checkout" }));
    expect(all.rows.map((r) => r.id)).toEqual([textId]);
    expect(all.counts).toMatchObject({ CLOSED: 1, NEW: 1 });
    expect(await listRequests(db, ctx, { status: "NOPE" })).toMatchObject({ ok: false, code: "VALIDATION" });
  });
});
