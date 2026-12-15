import { and, asc, desc, eq, ilike, inArray, lt, or, sql } from "drizzle-orm";
import {
  clientReplySchema,
  MAX_VOICE_BYTES,
  openRequestStatuses,
  requestListQuerySchema,
  requestNoteSchema,
  requestPatchSchema,
  requestStatusLabels,
  requestSubmitSchema,
  requestTaskSchema,
  requestTypeLabels,
  voiceMimeTypes,
  type RequestStatus,
  type TriageResult,
} from "@/lib/schemas/client-requests";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import { describeTriageError, getTriager, type Triager } from "@/server/lib/ai/triage";
import { getTranscriber, type Transcriber } from "@/server/lib/ai/transcribe";
import { requestNewForTeam, requestUpdateForClient } from "@/server/lib/mail/templates";
import type { MailProvider } from "@/server/lib/mail/provider";
import { fail, ok } from "@/server/lib/result";
import { supabaseStorage, type Storage } from "@/server/lib/storage";
import { logActivity } from "@/server/services/activity";
import type { ServiceContext } from "@/server/services/companies";
import { sendSystemMail } from "@/server/services/outbound-mail";
import { createTask } from "@/server/services/project-tasks";
import { isStaffMember } from "@/server/services/staff";
import type { AuthedUser } from "@/server/session-user";

/**
 * Client requests: a client types or speaks what they need on the portal; the dashboard transcribes the voice note,
 * asks Claude to turn it into a ticket, and the team works it. Every public change is shown to the client.
 * Client-facing functions take the signed-in user and only touch that user's company.
 */
const { clientRequests, clientRequestUpdates, companies, deliveryProjects, companyModules, modulesLibrary, user, allowedEmails, mailConnections, legacyFreelancers, projectTasks } =
  schema;

export const voiceBucket = () => process.env.VOICE_NOTES_BUCKET || "client-voice-notes";

export type RequestDeps = {
  storage?: Storage;
  transcriber?: Transcriber | null;
  triager?: Triager | null;
  /** Mail provider override for tests; undefined uses the organisation's Gmail connection. */
  mailProvider?: MailProvider | null;
};

type RequestRow = typeof clientRequests.$inferSelect;
type UpdateRow = typeof clientRequestUpdates.$inferSelect;

const audioExt: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
};

/** `audio/webm;codecs=opus` becomes `audio/webm`. Unknown types are refused. */
export function normaliseAudioMime(raw: string): string | null {
  const base = raw.split(";")[0].trim().toLowerCase();
  return (voiceMimeTypes as readonly string[]).includes(base) ? base : null;
}

const placeholderTitle = (text: string | undefined, voice: boolean) => {
  const source = (text ?? "").replace(/\s+/g, " ").trim();
  if (source) return source.length > 80 ? `${source.slice(0, 77)}...` : source;
  return voice ? "Voice note" : "Request";
};

const readOnlyRefusal = (u: AuthedUser) => (u.previewReadOnly ? fail("FORBIDDEN", "This is a read-only preview of a real account. Nothing can be changed.") : null);
const NO_CLIENT = "No client record is linked to this sign-in. Ask the team to link it.";
const CLOSED_STATUSES = ["RESOLVED", "CLOSED", "DECLINED"];

/* ------------------------------- shapes ------------------------------- */

/** What the client sees of an update: internal notes are never included, and team names show as Reshuffle. */
const publicUpdate = (u: UpdateRow) => ({
  id: u.id,
  authorRole: u.authorRole,
  authorName: u.authorRole === "CLIENT" ? u.authorName : "Reshuffle",
  kind: u.kind,
  toStatus: u.toStatus,
  body: u.body,
  createdAt: u.createdAt,
});

/** What the client sees of a request: their words, the understood title and the status, never internal fields. */
const clientView = (r: RequestRow, updates: UpdateRow[], projectName: string | null) => ({
  id: r.id,
  channel: r.channel,
  clientText: r.clientText,
  transcript: r.transcript,
  hasAudio: r.audioPath !== null,
  audioSeconds: r.audioSeconds,
  title: r.title,
  type: r.type,
  status: r.status,
  projectId: r.projectId,
  projectName,
  resolutionNote: r.resolutionNote,
  resolvedAt: r.resolvedAt,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  updates: updates.filter((u) => !u.internal).map(publicUpdate),
});
export type ClientRequestView = ReturnType<typeof clientView>;

type NewUpdate = {
  orgId: string;
  requestId: string;
  authorRole: "TEAM" | "CLIENT" | "SYSTEM";
  authorName?: string | null;
  authorUserId?: string | null;
  kind?: "NOTE" | "STATUS" | "RESOLUTION";
  fromStatus?: string | null;
  toStatus?: string | null;
  body?: string | null;
  internal?: boolean;
};

async function insertUpdate(db: Db, input: NewUpdate) {
  const [row] = await db
    .insert(clientRequestUpdates)
    .values({
      orgId: input.orgId,
      requestId: input.requestId,
      authorRole: input.authorRole,
      authorName: input.authorName?.slice(0, 200) ?? null,
      authorUserId: input.authorUserId ?? null,
      kind: input.kind ?? "NOTE",
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      body: input.body ?? null,
      internal: input.internal ?? false,
    })
    .returning();
  return row;
}

async function updatesFor(db: Db, requestIds: string[]) {
  const grouped = new Map<string, UpdateRow[]>();
  if (requestIds.length === 0) return grouped;
  const rows = await db.select().from(clientRequestUpdates).where(inArray(clientRequestUpdates.requestId, requestIds)).orderBy(asc(clientRequestUpdates.createdAt));
  for (const row of rows) grouped.set(row.requestId, [...(grouped.get(row.requestId) ?? []), row]);
  return grouped;
}

/* ------------------------------- client ------------------------------- */

export type AudioUpload = { bytes: Buffer; mime: string };

/**
 * Saves a client's request straight away (text, voice note or both). Transcription and triage run afterwards in
 * `processRequest`, so the client is not kept waiting; the route schedules it with `after()`.
 */
export async function submitClientRequest(db: Db, u: AuthedUser, raw: unknown, audio: AudioUpload | null, deps: RequestDeps = {}) {
  const refused = readOnlyRefusal(u);
  if (refused) return refused;
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);

  const parsed = requestSubmitSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid request", parsed.error.flatten());
  const input = parsed.data;

  let mime: string | null = null;
  if (audio) {
    if (audio.bytes.length === 0) return fail("VALIDATION", "The voice note is empty. Record it again.");
    if (audio.bytes.length > MAX_VOICE_BYTES) return fail("VALIDATION", "The voice note is too long. Keep it under 3 minutes.");
    mime = normaliseAudioMime(audio.mime);
    if (!mime) return fail("VALIDATION", "This audio format is not supported.");
  }
  if (!input.text && !audio) return fail("VALIDATION", "Type a message or record a voice note.");

  const company = (await db.select({ id: companies.id }).from(companies).where(and(eq(companies.id, companyId), eq(companies.orgId, u.orgId))).limit(1))[0];
  if (!company) return fail("NOT_FOUND", NO_CLIENT);

  let projectName: string | null = null;
  if (input.projectId) {
    const project = (
      await db
        .select({ id: deliveryProjects.id, name: deliveryProjects.name })
        .from(deliveryProjects)
        .where(and(eq(deliveryProjects.id, input.projectId), eq(deliveryProjects.companyId, companyId), eq(deliveryProjects.orgId, u.orgId)))
        .limit(1)
    )[0];
    if (!project) return fail("NOT_FOUND", "Project not found");
    projectName = project.name;
  }

  const browserTranscript = audio ? (input.browserTranscript ?? null) : null;
  const [row] = await db
    .insert(clientRequests)
    .values({
      orgId: u.orgId,
      companyId,
      projectId: input.projectId ?? null,
      submittedByUserId: u.id,
      submittedByName: u.name?.slice(0, 200) ?? null,
      channel: audio ? "VOICE" : "TEXT",
      clientText: input.text ?? null,
      audioMime: mime,
      audioBytes: audio ? audio.bytes.length : null,
      audioSeconds: audio ? (input.audioSeconds ?? null) : null,
      transcript: browserTranscript,
      transcriptSource: browserTranscript ? "BROWSER" : null,
      title: placeholderTitle(input.text ?? browserTranscript ?? undefined, Boolean(audio)),
    })
    .returning();

  let stored = row;
  if (audio && mime) {
    const path = `${u.orgId}/${row.id}.${audioExt[mime] ?? "audio"}`;
    try {
      await putWithBucket(deps.storage ?? supabaseStorage, voiceBucket(), path, audio.bytes, mime);
      [stored] = await db.update(clientRequests).set({ audioPath: path }).where(eq(clientRequests.id, row.id)).returning();
    } catch (error) {
      console.error("Could not store a voice note", error instanceof Error ? error.message : error);
      await insertUpdate(db, {
        orgId: u.orgId,
        requestId: row.id,
        authorRole: "SYSTEM",
        body: "The voice note could not be stored. Ask the client to send it again if the transcript is missing.",
        internal: true,
      });
    }
  }

  await logActivity({ actorId: u.id, action: "client_request.submitted", module: "requests", entityType: "client_request", entityId: row.id, metadata: { channel: row.channel } }, db);
  return ok(clientView(stored, [], projectName));
}

/** Stores a file, creating the private bucket the first time if it does not exist yet. */
async function putWithBucket(storage: Storage, bucket: string, path: string, bytes: Buffer, mime: string) {
  try {
    await storage.put(bucket, path, bytes, mime);
  } catch (error) {
    if (!storage.createBucket) throw error;
    await storage.createBucket(bucket);
    await storage.put(bucket, path, bytes, mime);
  }
}

/** The client's requests (their whole company's), newest first, with public updates. */
export async function listClientRequests(db: Db, u: AuthedUser) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const rows = await db
    .select({ request: clientRequests, projectName: deliveryProjects.name })
    .from(clientRequests)
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .where(and(eq(clientRequests.companyId, companyId), eq(clientRequests.orgId, u.orgId)))
    .orderBy(desc(clientRequests.createdAt))
    .limit(100);
  const updates = await updatesFor(
    db,
    rows.map((r) => r.request.id)
  );
  return ok(rows.map((r) => clientView(r.request, updates.get(r.request.id) ?? [], r.projectName)));
}

async function findClientRequest(db: Db, u: AuthedUser, id: string) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return null;
  const rows = await db
    .select()
    .from(clientRequests)
    .where(and(eq(clientRequests.id, id), eq(clientRequests.companyId, companyId), eq(clientRequests.orgId, u.orgId)))
    .limit(1);
  return rows[0] ?? null;
}

/** A client's reply. On a resolved or declined request, `reopen` sends it back to the team. */
export async function replyToClientRequest(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const refused = readOnlyRefusal(u);
  if (refused) return refused;
  const parsed = clientReplySchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid reply");
  const request = await findClientRequest(db, u, id);
  if (!request) return fail("NOT_FOUND", "Request not found");

  const reopen = parsed.data.reopen && CLOSED_STATUSES.includes(request.status);
  const base = { orgId: u.orgId, requestId: id, authorRole: "CLIENT" as const, authorName: u.name, authorUserId: u.id, body: parsed.data.body };
  if (reopen) {
    await db.update(clientRequests).set({ status: "ACKNOWLEDGED", resolvedAt: null, updatedAt: new Date() }).where(eq(clientRequests.id, id));
    await insertUpdate(db, { ...base, kind: "STATUS", fromStatus: request.status, toStatus: "ACKNOWLEDGED" });
  } else {
    await db.update(clientRequests).set({ updatedAt: new Date() }).where(eq(clientRequests.id, id));
    await insertUpdate(db, base);
  }
  await logActivity({ actorId: u.id, action: reopen ? "client_request.reopened" : "client_request.client_replied", module: "requests", entityType: "client_request", entityId: id }, db);
  return ok({ id, reopened: reopen });
}

/** The audio of one of the client's own requests. */
export async function getClientRequestAudio(db: Db, u: AuthedUser, id: string, storage: Storage = supabaseStorage) {
  const request = await findClientRequest(db, u, id);
  if (!request?.audioPath) return fail("NOT_FOUND", "Voice note not found");
  const bytes = await storage.get(voiceBucket(), request.audioPath);
  if (!bytes) return fail("NOT_FOUND", "Voice note not found");
  return ok({ bytes, mime: request.audioMime ?? "application/octet-stream" });
}

/* ----------------------- transcription and triage ----------------------- */

async function triageContext(db: Db, request: RequestRow) {
  const [company, project, modules] = await Promise.all([
    db.select({ name: companies.name }).from(companies).where(eq(companies.id, request.companyId)).limit(1),
    request.projectId ? db.select({ name: deliveryProjects.name }).from(deliveryProjects).where(eq(deliveryProjects.id, request.projectId)).limit(1) : Promise.resolve([]),
    db
      .select({ name: modulesLibrary.name })
      .from(companyModules)
      .innerJoin(modulesLibrary, eq(modulesLibrary.id, companyModules.moduleId))
      .where(eq(companyModules.companyId, request.companyId)),
  ]);
  return { companyName: company[0]?.name ?? "Client", projectName: project[0]?.name ?? null, modules: modules.map((m) => m.name) };
}

const detailsOf = (t: TriageResult) => ({
  affectedArea: t.affected_area,
  stepsToReproduce: t.steps_to_reproduce,
  expectedResult: t.expected_result,
  acceptanceCriteria: t.acceptance_criteria,
  clientAcknowledgement: t.client_acknowledgement,
  englishTranslation: t.english_translation,
});
export type RequestDetails = ReturnType<typeof detailsOf>;

/**
 * Transcribes the voice note (when a speech-to-text service is set up), then triages with Claude. Never throws:
 * failures are recorded on the request so the team sees "Needs triage". `notifyTeam` emails the company mailbox.
 */
export async function processRequest(db: Db, orgId: string, id: string, deps: RequestDeps & { notifyTeam?: boolean } = {}) {
  let request = (await db.select().from(clientRequests).where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, orgId))).limit(1))[0];
  if (!request) return fail("NOT_FOUND", "Request not found");

  const transcriber = deps.transcriber === undefined ? getTranscriber() : deps.transcriber;
  if (request.audioPath && transcriber && request.transcriptSource !== "SERVER") {
    try {
      const bytes = await (deps.storage ?? supabaseStorage).get(voiceBucket(), request.audioPath);
      if (bytes) {
        const text = await transcriber.transcribe(bytes, request.audioMime ?? "audio/webm", request.audioPath.split("/").pop() ?? "voice-note");
        if (text) [request] = await db.update(clientRequests).set({ transcript: text, transcriptSource: "SERVER" }).where(eq(clientRequests.id, id)).returning();
      }
    } catch (error) {
      // The browser transcript, if any, stays; the team can still play the audio.
      await insertUpdate(db, {
        orgId,
        requestId: id,
        authorRole: "SYSTEM",
        body: `Speech-to-text failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`,
        internal: true,
      });
    }
  }

  const triager = deps.triager === undefined ? getTriager() : deps.triager;
  if (!triager) {
    [request] = await db.update(clientRequests).set({ aiStatus: "SKIPPED", aiError: "AI triage is not set up (ANTHROPIC_API_KEY)" }).where(eq(clientRequests.id, id)).returning();
  } else if (!request.clientText && !request.transcript) {
    [request] = await db
      .update(clientRequests)
      .set({ aiStatus: "FAILED", aiError: "Nothing to read: the voice note has no transcript. Listen to it and fill in the summary." })
      .where(eq(clientRequests.id, id))
      .returning();
  } else {
    try {
      const result = await triager.triage({ ...(await triageContext(db, request)), typedText: request.clientText, transcript: request.transcript });
      const firstTriage = request.aiStatus !== "DONE";
      [request] = await db
        .update(clientRequests)
        .set({
          type: result.type,
          priority: result.priority,
          language: result.language,
          title: result.title.trim().slice(0, 200) || request.title,
          summary: result.summary,
          details: detailsOf(result),
          aiStatus: "DONE",
          aiModel: triager.model,
          aiError: null,
          triagedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(clientRequests.id, id))
        .returning();
      if (firstTriage && result.client_acknowledgement.trim()) {
        await insertUpdate(db, { orgId, requestId: id, authorRole: "SYSTEM", body: result.client_acknowledgement.trim().slice(0, 1000) });
      }
    } catch (error) {
      [request] = await db.update(clientRequests).set({ aiStatus: "FAILED", aiError: describeTriageError(error) }).where(eq(clientRequests.id, id)).returning();
    }
  }

  if (deps.notifyTeam) await notifyTeam(db, request, deps.mailProvider);
  return ok(request);
}

const mailOptions = (provider: MailProvider | null | undefined) => (provider === undefined ? {} : { provider });

/** Emails the company mailbox (the Gmail account the dashboard sends from) about a new request. Best effort. */
async function notifyTeam(db: Db, request: RequestRow, provider: MailProvider | null | undefined) {
  try {
    const mailbox = (
      await db
        .select({ email: mailConnections.email })
        .from(mailConnections)
        .where(and(eq(mailConnections.orgId, request.orgId), eq(mailConnections.status, "ACTIVE")))
        .limit(1)
    )[0];
    if (!mailbox) return;
    const company = (await db.select({ name: companies.name }).from(companies).where(eq(companies.id, request.companyId)).limit(1))[0];
    const content = requestNewForTeam({
      companyName: company?.name ?? "A client",
      title: request.title,
      type: requestTypeLabels[request.type as keyof typeof requestTypeLabels] ?? request.type,
      priority: request.priority,
      summary: request.summary,
      id: request.id,
    });
    await sendSystemMail(
      db,
      { orgId: request.orgId, userId: request.submittedByUserId ?? "system" },
      { kind: "REQUEST_NEW", to: mailbox.email, ...content, idempotencyKey: `request-new-${request.id}`, entityType: "client_request", entityId: request.id, companyId: request.companyId },
      mailOptions(provider)
    );
  } catch (error) {
    console.error("Could not email the team about a client request", error instanceof Error ? error.message : error);
  }
}

/** Emails the client who sent the request (or the client's first sign-in) about an update. Best effort. */
async function notifyClient(db: Db, ctx: ServiceContext, request: RequestRow, note: string | null, updateId: string, provider: MailProvider | null | undefined) {
  try {
    let to: string | null = null;
    if (request.submittedByUserId) {
      to = (await db.select({ email: user.email }).from(user).where(eq(user.id, request.submittedByUserId)).limit(1))[0]?.email ?? null;
    }
    if (!to) {
      const rows = await db
        .select({ email: allowedEmails.email })
        .from(allowedEmails)
        .where(and(eq(allowedEmails.companyId, request.companyId), eq(allowedEmails.orgId, request.orgId), eq(allowedEmails.role, "CLIENT")))
        .limit(1);
      to = rows[0]?.email ?? null;
    }
    if (!to) return false;
    const content = requestUpdateForClient({ title: request.title, status: requestStatusLabels[request.status as RequestStatus] ?? request.status, note });
    const sent = await sendSystemMail(
      db,
      ctx,
      { kind: "REQUEST_UPDATE", to, ...content, idempotencyKey: `request-update-${updateId}`, entityType: "client_request", entityId: request.id, companyId: request.companyId },
      mailOptions(provider)
    );
    return sent.ok;
  } catch (error) {
    console.error("Could not email the client about a request", error instanceof Error ? error.message : error);
    return false;
  }
}

/* --------------------------------- team --------------------------------- */

async function findRequest(db: Db, ctx: ServiceContext, id: string) {
  const rows = await db.select().from(clientRequests).where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, ctx.orgId))).limit(1);
  return rows[0] ?? null;
}

/** The desk: requests with client, project and assignee names. The default is the open ones, most urgent first. */
export async function listRequests(db: Db, ctx: ServiceContext, raw: unknown) {
  const parsed = requestListQuerySchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", "Invalid filter");
  const q = parsed.data;
  const statusFilter =
    q.status === "ALL" ? undefined : q.status === "OPEN" ? inArray(clientRequests.status, [...openRequestStatuses]) : eq(clientRequests.status, q.status);
  const search = q.q ? `%${q.q.replace(/[%_\\]/g, "\\$&")}%` : null;
  const priorityRank = sql<number>`case ${clientRequests.priority} when 'URGENT' then 0 when 'HIGH' then 1 when 'NORMAL' then 2 else 3 end`;

  const rows = await db
    .select({
      id: clientRequests.id,
      companyId: clientRequests.companyId,
      companyName: companies.name,
      projectId: clientRequests.projectId,
      projectName: deliveryProjects.name,
      channel: clientRequests.channel,
      title: clientRequests.title,
      type: clientRequests.type,
      priority: clientRequests.priority,
      status: clientRequests.status,
      language: clientRequests.language,
      aiStatus: clientRequests.aiStatus,
      assigneeUserId: clientRequests.assigneeUserId,
      assigneeName: user.name,
      taskId: clientRequests.taskId,
      submittedByName: clientRequests.submittedByName,
      createdAt: clientRequests.createdAt,
      updatedAt: clientRequests.updatedAt,
    })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .leftJoin(user, eq(user.id, clientRequests.assigneeUserId))
    .where(
      and(
        eq(clientRequests.orgId, ctx.orgId),
        statusFilter,
        q.type ? eq(clientRequests.type, q.type) : undefined,
        q.companyId ? eq(clientRequests.companyId, q.companyId) : undefined,
        search
          ? or(ilike(clientRequests.title, search), ilike(companies.name, search), ilike(clientRequests.clientText, search), ilike(clientRequests.transcript, search))
          : undefined
      )
    )
    .orderBy(q.status === "OPEN" ? priorityRank : desc(clientRequests.createdAt), desc(clientRequests.createdAt))
    .limit(300);
  return ok(rows);
}

/** Open, new and urgent counts, for the desk header and the bell. */
export async function countOpenRequests(db: Db, orgId: string) {
  const rows = await db
    .select({ status: clientRequests.status, priority: clientRequests.priority, n: sql<number>`count(*)::int` })
    .from(clientRequests)
    .where(and(eq(clientRequests.orgId, orgId), inArray(clientRequests.status, [...openRequestStatuses])))
    .groupBy(clientRequests.status, clientRequests.priority);
  const sum = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).reduce((s, r) => s + Number(r.n), 0);
  return { open: sum(() => true), new: sum((r) => r.status === "NEW"), urgent: sum((r) => r.priority === "URGENT") };
}

/** One request with everything the team needs, including internal notes. */
export async function getRequest(db: Db, ctx: ServiceContext, id: string) {
  const row = (
    await db
      .select({ request: clientRequests, companyName: companies.name, projectName: deliveryProjects.name })
      .from(clientRequests)
      .innerJoin(companies, eq(companies.id, clientRequests.companyId))
      .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
      .where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, ctx.orgId)))
      .limit(1)
  )[0];
  if (!row) return fail("NOT_FOUND", "Request not found");
  const r = row.request;
  const [updates, assignee, task, projects] = await Promise.all([
    updatesFor(db, [id]),
    r.assigneeUserId ? db.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, r.assigneeUserId)).limit(1) : Promise.resolve([]),
    r.taskId
      ? db
          .select({ id: projectTasks.id, title: projectTasks.title, status: projectTasks.status, projectId: projectTasks.projectId, assigneeName: legacyFreelancers.freelancer })
          .from(projectTasks)
          .leftJoin(legacyFreelancers, eq(legacyFreelancers.id, projectTasks.assigneeId))
          .where(eq(projectTasks.id, r.taskId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({ id: deliveryProjects.id, name: deliveryProjects.name, status: deliveryProjects.status })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.companyId, r.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .orderBy(desc(deliveryProjects.createdAt)),
  ]);
  const { audioPath, ...rest } = r;
  return ok({
    ...rest,
    details: (r.details ?? null) as RequestDetails | null,
    hasAudio: audioPath !== null,
    companyName: row.companyName,
    projectName: row.projectName,
    assignee: assignee[0] ?? null,
    task: task[0] ?? null,
    clientProjects: projects,
    updates: updates.get(id) ?? [],
  });
}

/**
 * The team changes a request: status, type, priority, title, summary, assignee or project, with an optional note.
 * A status change or a public note is posted on the request and emailed to the client; internal notes are not.
 */
export async function updateRequest(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, deps: RequestDeps = {}) {
  const parsed = requestPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid change", parsed.error.flatten());
  const input = parsed.data;
  const request = await findRequest(db, ctx, id);
  if (!request) return fail("NOT_FOUND", "Request not found");

  if (input.assigneeUserId && !(await isStaffMember(db, ctx.orgId, input.assigneeUserId))) return fail("VALIDATION", "Assign the request to an active team member");
  if (input.projectId) {
    const project = await db
      .select({ id: deliveryProjects.id })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.id, input.projectId), eq(deliveryProjects.companyId, request.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .limit(1);
    if (project.length === 0) return fail("NOT_FOUND", "That project is not one of this client's");
  }

  const note = input.note || null;
  const statusChanged = input.status !== undefined && input.status !== request.status;
  if (statusChanged && (input.status === "RESOLVED" || input.status === "DECLINED")) {
    if (!note) return fail("VALIDATION", input.status === "RESOLVED" ? "Tell the client what was done before resolving" : "Tell the client why before declining");
    if (input.internal) return fail("VALIDATION", "The note sent with a resolution must be visible to the client");
  }

  const now = new Date();
  const [updated] = await db
    .update(clientRequests)
    .set({
      ...(input.type ? { type: input.type } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.assigneeUserId !== undefined ? { assigneeUserId: input.assigneeUserId || null } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId || null } : {}),
      ...(statusChanged ? { status: input.status } : {}),
      ...(statusChanged && input.status === "RESOLVED" ? { resolvedAt: now, resolvedBy: ctx.userId, resolutionNote: note } : {}),
      ...(statusChanged && input.status === "DECLINED" ? { resolutionNote: note, resolvedAt: null } : {}),
      ...(statusChanged && input.status !== "RESOLVED" && input.status !== "CLOSED" && input.status !== "DECLINED" ? { resolvedAt: null } : {}),
      updatedAt: now,
    })
    .where(eq(clientRequests.id, id))
    .returning();

  let emailed = false;
  const base = { orgId: ctx.orgId, requestId: id, authorRole: "TEAM" as const, authorName: actorName, authorUserId: ctx.userId, body: note };
  if (statusChanged) {
    const internal = note ? input.internal : false;
    const update = await insertUpdate(db, { ...base, kind: input.status === "RESOLVED" ? "RESOLUTION" : "STATUS", fromStatus: request.status, toStatus: input.status, internal });
    if (!internal) emailed = await notifyClient(db, ctx, updated, note, update.id, deps.mailProvider);
  } else if (note) {
    const update = await insertUpdate(db, { ...base, internal: input.internal });
    if (!input.internal) emailed = await notifyClient(db, ctx, updated, note, update.id, deps.mailProvider);
  }

  await logActivity(
    {
      actorId: ctx.userId,
      action: statusChanged ? `client_request.${String(input.status).toLowerCase()}` : note ? "client_request.noted" : "client_request.updated",
      module: "requests",
      entityType: "client_request",
      entityId: id,
    },
    db
  );
  return ok({ id, status: updated.status, emailed });
}

/** A note from the team. Public notes are shown (and emailed) to the client; internal ones are not. */
export async function addRequestNote(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, deps: RequestDeps = {}) {
  const parsed = requestNoteSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid note");
  return updateRequest(db, ctx, actorName, id, { note: parsed.data.body, internal: parsed.data.internal }, deps);
}

/** Runs transcription and triage again, for example after the AI key was added or the first attempt failed. */
export async function retriageRequest(db: Db, ctx: ServiceContext, id: string, deps: RequestDeps = {}) {
  const request = await findRequest(db, ctx, id);
  if (!request) return fail("NOT_FOUND", "Request not found");
  const triager = deps.triager === undefined ? getTriager() : deps.triager;
  if (!triager) return fail("CONFLICT", "AI triage is not set up. Add ANTHROPIC_API_KEY to the environment.");
  const result = await processRequest(db, ctx.orgId, id, { ...deps, triager });
  if (!result.ok) return result;
  await logActivity({ actorId: ctx.userId, action: "client_request.retriaged", module: "requests", entityType: "client_request", entityId: id }, db);
  return ok({ id, aiStatus: result.data.aiStatus, aiError: result.data.aiError });
}

/** Puts the request on the project's task board (optionally for a freelancer) and links the two. */
export async function createTaskFromRequest(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = requestTaskSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid task");
  const request = await findRequest(db, ctx, id);
  if (!request) return fail("NOT_FOUND", "Request not found");
  if (request.taskId) return fail("CONFLICT", "This request already has a task");
  const projectId = parsed.data.projectId ?? request.projectId;
  if (!projectId) return fail("VALIDATION", "Choose the project the task belongs to");
  const project = await db
    .select({ id: deliveryProjects.id })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.id, projectId), eq(deliveryProjects.companyId, request.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
    .limit(1);
  if (project.length === 0) return fail("NOT_FOUND", "That project is not one of this client's");

  const details = (request.details ?? {}) as Partial<RequestDetails>;
  const description = [
    request.summary ?? request.clientText ?? request.transcript ?? "",
    details.stepsToReproduce?.length ? `\nSteps:\n${details.stepsToReproduce.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "",
    details.acceptanceCriteria?.length ? `\nDone when:\n${details.acceptanceCriteria.map((s) => `- ${s}`).join("\n")}` : "",
    `\nFrom client request ${request.id}`,
  ]
    .join("\n")
    .trim()
    .slice(0, 4000);
  const priority = request.priority === "URGENT" || request.priority === "HIGH" ? "HIGH" : request.priority === "LOW" ? "LOW" : "MEDIUM";

  const task = await createTask(db, ctx, projectId, {
    title: `[${requestTypeLabels[request.type as keyof typeof requestTypeLabels] ?? "Request"}] ${request.title}`.slice(0, 200),
    description,
    status: "TODO",
    priority,
    dueDate: parsed.data.dueDate ?? null,
    assigneeId: parsed.data.assigneeId || null,
  });
  if (!task.ok) return task;

  const moveOn = request.status === "NEW";
  await db
    .update(clientRequests)
    .set({ taskId: task.data.id, projectId, ...(moveOn ? { status: "ACKNOWLEDGED" } : {}), updatedAt: new Date() })
    .where(eq(clientRequests.id, id));
  await insertUpdate(db, {
    orgId: ctx.orgId,
    requestId: id,
    authorRole: "TEAM",
    authorName: actorName,
    authorUserId: ctx.userId,
    kind: moveOn ? "STATUS" : "NOTE",
    fromStatus: moveOn ? "NEW" : null,
    toStatus: moveOn ? "ACKNOWLEDGED" : null,
    body: "Added to the project plan.",
  });
  await logActivity({ actorId: ctx.userId, action: "client_request.task_created", module: "requests", entityType: "client_request", entityId: id, metadata: { taskId: task.data.id } }, db);
  return ok({ id, taskId: task.data.id, projectId });
}

export async function getRequestAudio(db: Db, ctx: ServiceContext, id: string, storage: Storage = supabaseStorage) {
  const request = await findRequest(db, ctx, id);
  if (!request?.audioPath) return fail("NOT_FOUND", "Voice note not found");
  const bytes = await storage.get(voiceBucket(), request.audioPath);
  if (!bytes) return fail("NOT_FOUND", "Voice note not found");
  return ok({ bytes, mime: request.audioMime ?? "application/octet-stream" });
}

/** Requests whose triage never ran (for example the function stopped early). The daily cron retries them. */
export async function retryPendingTriage(db: Db, deps: RequestDeps = {}, now = new Date()) {
  const cutoff = new Date(now.getTime() - 10 * 60 * 1000);
  const pending = await db
    .select({ id: clientRequests.id, orgId: clientRequests.orgId })
    .from(clientRequests)
    .where(and(eq(clientRequests.aiStatus, "PENDING"), lt(clientRequests.createdAt, cutoff)))
    .orderBy(asc(clientRequests.createdAt))
    // A few per run keeps the cron inside its time limit; the rest wait for the next run or a person.
    .limit(3);
  for (const p of pending) await processRequest(db, p.orgId, p.id, deps);
  return pending.length;
}
