import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import { newId } from "@/lib/ids";
import {
  MAX_AUDIO_BYTES,
  audioTypes,
  clientRequestInputSchema,
  clientRequestReplySchema,
  openRequestStatuses,
  requestKindLabels,
  requestListQuerySchema,
  requestNoteSchema,
  requestPatchSchema,
  requestResolveSchema,
  requestTaskSchema,
  type RequestKind,
  type RequestStatus,
} from "@/lib/schemas/requests";
import { guessTriage, triageRequest, type TriageInput, type Triager } from "@/server/lib/ai/triage";
import type { MailProvider } from "@/server/lib/mail/provider";
import { fail, ok, type Result } from "@/server/lib/result";
import type { Storage } from "@/server/lib/storage";
import { logActivity } from "@/server/services/activity";
import type { ServiceContext } from "@/server/services/companies";
import { sendRequestUpdateMail } from "@/server/services/outbound-mail";
import { createTask } from "@/server/services/project-tasks";
import { isStaffMember } from "@/server/services/staff";
import type { AuthedUser } from "@/server/session-user";

/**
 * Client requests: what clients send from the portal as a text or voice note, read by Claude and handled by the team
 * as a ticket. Clients only ever reach requests of their own company and only public timeline entries.
 */
const { clientRequests, clientRequestEvents, companies, deliveryProjects, user: users } = schema;

export const AUDIO_BUCKET = "client-requests";

type Request = typeof clientRequests.$inferSelect;
type EventType = "CREATED" | "TRIAGED" | "STATUS" | "ASSIGNED" | "NOTE" | "RESOLVED" | "REOPENED" | "CONFIRMED" | "TASK";
type Author = { role: "TEAM" | "CLIENT" | "SYSTEM"; name: string; userId: string | null };

const SYSTEM: Author = { role: "SYSTEM", name: "Reshuffle", userId: null };
const isOpen = (status: string) => (openRequestStatuses as readonly string[]).includes(status);

async function addEvent(
  db: Db,
  orgId: string,
  requestId: string,
  author: Author,
  event: { type: EventType; body?: string; public?: boolean; from?: string | null; to?: string | null }
) {
  await db.insert(clientRequestEvents).values({
    orgId,
    requestId,
    type: event.type,
    authorRole: author.role,
    authorName: author.name.slice(0, 200),
    authorUserId: author.userId,
    body: event.body ?? "",
    public: event.public ?? false,
    fromStatus: event.from ?? null,
    toStatus: event.to ?? null,
  });
}

const audioExt: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav" };

/** `audio/webm;codecs=opus` -> `audio/webm`; anything not on the list -> null. */
export function normaliseAudioType(type: string): (typeof audioTypes)[number] | null {
  const base = type.split(";")[0].trim().toLowerCase();
  return (audioTypes as readonly string[]).includes(base) ? (base as (typeof audioTypes)[number]) : null;
}

/* ---------------------------------- client ---------------------------------- */

const NO_CLIENT = "No client record is linked to this sign-in. Ask the team to link it.";
const READ_ONLY = "This is a read-only preview of a real account. Nothing can be changed.";

function clientCompany(user: AuthedUser): Result<string> {
  if (user.role !== "CLIENT" || !user.links.companyId) return fail("NOT_FOUND", NO_CLIENT);
  return ok(user.links.companyId);
}

export type AudioUpload = { bytes: Buffer; type: string };

/**
 * A client sends a request. It is saved straight away with a keyword guess of its type, so nothing is lost if the AI
 * is slow or down; `runTriage` then fills in Claude's reading. Audio goes to private storage before the row is written.
 */
export async function createClientRequest(db: Db, user: AuthedUser, raw: unknown, audio: AudioUpload | null, storage: Storage) {
  if (user.previewReadOnly) return fail("FORBIDDEN", READ_ONLY);
  const company = clientCompany(user);
  if (!company.ok) return company;
  const companyId = company.data;

  const parsed = clientRequestInputSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid request");
  const input = parsed.data;
  if (!input.body && !input.transcript && !audio) return fail("VALIDATION", "Type a message or record a voice note");

  let audioType: (typeof audioTypes)[number] | null = null;
  if (audio) {
    if (audio.bytes.length === 0) return fail("VALIDATION", "The voice note is empty");
    if (audio.bytes.length > MAX_AUDIO_BYTES) return fail("VALIDATION", "The voice note is too long. Keep it under 5 minutes.");
    audioType = normaliseAudioType(audio.type);
    if (!audioType) return fail("VALIDATION", "This audio format is not supported");
  }

  if (input.projectId) {
    const project = await db
      .select({ id: deliveryProjects.id })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.id, input.projectId), eq(deliveryProjects.companyId, companyId), eq(deliveryProjects.orgId, user.orgId)))
      .limit(1);
    if (project.length === 0) return fail("NOT_FOUND", "Project not found");
  }

  const id = newId();
  let audioPath: string | null = null;
  if (audio && audioType) {
    audioPath = `${user.orgId}/${id}.${audioExt[audioType]}`;
    try {
      await storage.put(AUDIO_BUCKET, audioPath, audio.bytes, audioType);
    } catch {
      return fail("CONFLICT", "The voice note could not be saved. Please try again, or type the message.");
    }
  }

  const channel = audio || input.transcript ? "VOICE" : "TEXT";
  const guess = guessTriage({ body: input.body, transcript: input.transcript, channel, clientName: "", projects: [] });
  const now = new Date();
  const [row] = await db
    .insert(clientRequests)
    .values({
      id,
      orgId: user.orgId,
      companyId,
      projectId: input.projectId ?? null,
      submittedBy: user.id,
      submittedByName: user.name.slice(0, 200),
      channel,
      body: input.body,
      transcript: input.transcript || null,
      audioPath,
      audioType,
      audioSeconds: input.audioSeconds ?? null,
      kind: guess.kind,
      title: guess.title || (audio ? "Voice note" : "Client request"),
      summary: guess.summary,
      priority: guess.priority,
      language: guess.language,
      status: "NEW",
      clientSeenAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await addEvent(db, user.orgId, id, { role: "CLIENT", name: user.name, userId: user.id }, { type: "CREATED", public: true, to: "NEW" });
  await logActivity({ actorId: user.id, action: "client_request.created", module: "requests", entityType: "client_request", entityId: id }, db);
  return ok(toClientView(row, []));
}

/** Claude reads the request and fills in type, title, summary, priority and a reply. Safe to run again. */
export async function runTriage(db: Db, orgId: string, requestId: string, triager?: Triager | null) {
  const row = (await db.select().from(clientRequests).where(and(eq(clientRequests.id, requestId), eq(clientRequests.orgId, orgId))).limit(1))[0];
  if (!row) return fail("NOT_FOUND", "Request not found");
  const [company, projects] = await Promise.all([
    db.select({ name: companies.name }).from(companies).where(eq(companies.id, row.companyId)).limit(1),
    db.select({ name: deliveryProjects.name }).from(deliveryProjects).where(and(eq(deliveryProjects.companyId, row.companyId), eq(deliveryProjects.orgId, orgId))).limit(20),
  ]);
  const input: TriageInput = {
    body: row.body,
    transcript: row.transcript ?? "",
    channel: row.channel === "VOICE" ? "VOICE" : "TEXT",
    clientName: company[0]?.name ?? "",
    projects: projects.map((p) => p.name),
  };
  if (!input.body && !input.transcript) {
    await db
      .update(clientRequests)
      .set({ aiStatus: "SKIPPED", aiError: "Voice note without words; listen to the audio", updatedAt: new Date() })
      .where(eq(clientRequests.id, row.id));
    return ok({ status: "SKIPPED" as const });
  }

  const outcome = await triageRequest(input, triager);
  const r = outcome.result;
  const now = new Date();
  const done = outcome.status === "DONE";
  await db
    .update(clientRequests)
    .set({
      kind: r.kind,
      priority: r.priority,
      language: r.language,
      title: r.title,
      summary: r.summary,
      aiDetails: done ? { steps: r.steps, acceptance: r.acceptance, area: r.area } : null,
      aiReply: done && r.reply ? r.reply : null,
      aiStatus: outcome.status,
      aiModel: done ? outcome.model : null,
      aiError: done ? null : outcome.error,
      triagedAt: now,
      updatedAt: now,
      ...(done && r.reply ? { clientUpdatedAt: now } : {}),
    })
    .where(eq(clientRequests.id, row.id));
  await addEvent(db, orgId, row.id, SYSTEM, {
    type: "TRIAGED",
    body: done ? `AI read it as ${requestKindLabels[r.kind]}, ${r.priority.toLowerCase()} priority` : `AI not run: ${outcome.error}`,
  });
  return ok({ status: outcome.status });
}

type PublicEvent = { id: string; type: string; authorRole: string; authorName: string; body: string; toStatus: string | null; createdAt: Date };

function toClientView(r: Request, events: PublicEvent[]) {
  return {
    id: r.id,
    projectId: r.projectId,
    channel: r.channel,
    body: r.body,
    transcript: r.transcript,
    hasAudio: Boolean(r.audioPath),
    kind: r.kind,
    title: r.title,
    status: r.status,
    reply: r.aiReply,
    resolutionNote: r.resolutionNote,
    resolvedAt: r.resolvedAt,
    createdAt: r.createdAt,
    hasUpdate: Boolean(r.clientUpdatedAt && (!r.clientSeenAt || r.clientUpdatedAt > r.clientSeenAt)),
    events,
  };
}
export type ClientRequestView = ReturnType<typeof toClientView>;

/** The client's own requests, newest first, with the timeline entries meant for them. */
export async function listClientRequests(db: Db, user: AuthedUser) {
  const company = clientCompany(user);
  if (!company.ok) return company;
  const rows = await db
    .select()
    .from(clientRequests)
    .where(and(eq(clientRequests.companyId, company.data), eq(clientRequests.orgId, user.orgId)))
    .orderBy(desc(clientRequests.createdAt))
    .limit(100);
  const events = rows.length
    ? await db
        .select({
          id: clientRequestEvents.id,
          requestId: clientRequestEvents.requestId,
          type: clientRequestEvents.type,
          authorRole: clientRequestEvents.authorRole,
          authorName: clientRequestEvents.authorName,
          body: clientRequestEvents.body,
          toStatus: clientRequestEvents.toStatus,
          createdAt: clientRequestEvents.createdAt,
        })
        .from(clientRequestEvents)
        .where(and(inArray(clientRequestEvents.requestId, rows.map((r) => r.id)), eq(clientRequestEvents.public, true)))
        .orderBy(asc(clientRequestEvents.createdAt))
    : [];
  const byRequest = new Map<string, PublicEvent[]>();
  for (const { requestId, ...e } of events) byRequest.set(requestId, [...(byRequest.get(requestId) ?? []), e]);
  return ok(rows.map((r) => toClientView(r, byRequest.get(r.id) ?? [])));
}

/** The client opened their requests: updates so far are no longer new. */
export async function markClientRequestsSeen(db: Db, user: AuthedUser) {
  const company = clientCompany(user);
  if (!company.ok) return company;
  if (user.previewReadOnly) return ok({ seen: false });
  await db
    .update(clientRequests)
    .set({ clientSeenAt: new Date() })
    .where(and(eq(clientRequests.companyId, company.data), eq(clientRequests.orgId, user.orgId)));
  return ok({ seen: true });
}

/** The client confirms a fix (closes it), says it still needs work (reopens it) or adds a comment. */
export async function replyToClientRequest(db: Db, user: AuthedUser, requestId: string, raw: unknown) {
  if (user.previewReadOnly) return fail("FORBIDDEN", READ_ONLY);
  const company = clientCompany(user);
  if (!company.ok) return company;
  const parsed = clientRequestReplySchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid reply");
  const { action, body } = parsed.data;

  const row = (
    await db
      .select()
      .from(clientRequests)
      .where(and(eq(clientRequests.id, requestId), eq(clientRequests.companyId, company.data), eq(clientRequests.orgId, user.orgId)))
      .limit(1)
  )[0];
  if (!row) return fail("NOT_FOUND", "Request not found");
  const author: Author = { role: "CLIENT", name: user.name, userId: user.id };
  const finished = row.status === "RESOLVED" || row.status === "WONT_DO";
  const now = new Date();

  if (action === "COMMENT") {
    if (!body) return fail("VALIDATION", "Write your comment");
    await addEvent(db, user.orgId, row.id, author, { type: "NOTE", body, public: true });
    await db.update(clientRequests).set({ updatedAt: now }).where(eq(clientRequests.id, row.id));
  } else if (action === "CONFIRM") {
    if (!finished) return fail("CONFLICT", "Only a resolved request can be confirmed");
    await db.update(clientRequests).set({ status: "CLOSED", closedAt: now, updatedAt: now }).where(eq(clientRequests.id, row.id));
    await addEvent(db, user.orgId, row.id, author, { type: "CONFIRMED", body, public: true, from: row.status, to: "CLOSED" });
  } else {
    if (!finished && row.status !== "CLOSED") return fail("CONFLICT", "This request is still open");
    if (!body) return fail("VALIDATION", "Tell the team what still needs work");
    await db
      .update(clientRequests)
      .set({ status: "IN_PROGRESS", resolvedAt: null, closedAt: null, updatedAt: now })
      .where(eq(clientRequests.id, row.id));
    await addEvent(db, user.orgId, row.id, author, { type: "REOPENED", body, public: true, from: row.status, to: "IN_PROGRESS" });
  }
  await logActivity({ actorId: user.id, action: `client_request.${action.toLowerCase()}`, module: "requests", entityType: "client_request", entityId: row.id }, db);
  return ok({ id: row.id });
}

/* ----------------------------------- team ----------------------------------- */

const listColumns = {
  id: clientRequests.id,
  companyId: clientRequests.companyId,
  companyName: companies.name,
  projectId: clientRequests.projectId,
  projectName: deliveryProjects.name,
  submittedByName: clientRequests.submittedByName,
  channel: clientRequests.channel,
  kind: clientRequests.kind,
  title: clientRequests.title,
  priority: clientRequests.priority,
  language: clientRequests.language,
  status: clientRequests.status,
  aiStatus: clientRequests.aiStatus,
  assigneeUserId: clientRequests.assigneeUserId,
  assigneeName: users.name,
  taskId: clientRequests.taskId,
  createdAt: clientRequests.createdAt,
  updatedAt: clientRequests.updatedAt,
};

const priorityOrder = sql`case ${clientRequests.priority} when 'URGENT' then 0 when 'HIGH' then 1 when 'MEDIUM' then 2 else 3 end`;

export async function listRequests(db: Db, ctx: ServiceContext, query: unknown) {
  const parsed = requestListQuerySchema.safeParse(query ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid filter");
  const q = parsed.data;
  const statusFilter =
    q.status === "ALL" ? undefined : q.status === "OPEN" ? inArray(clientRequests.status, [...openRequestStatuses]) : eq(clientRequests.status, q.status);
  const search = q.q ? `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;

  const rows = await db
    .select(listColumns)
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .leftJoin(users, eq(users.id, clientRequests.assigneeUserId))
    .where(
      and(
        eq(clientRequests.orgId, ctx.orgId),
        statusFilter,
        q.kind ? eq(clientRequests.kind, q.kind) : undefined,
        q.companyId ? eq(clientRequests.companyId, q.companyId) : undefined,
        q.mine === "1" ? eq(clientRequests.assigneeUserId, ctx.userId) : undefined,
        search ? or(ilike(clientRequests.title, search), ilike(clientRequests.body, search), ilike(clientRequests.transcript, search), ilike(companies.name, search)) : undefined
      )
    )
    .orderBy(...(q.status === "OPEN" ? [priorityOrder, desc(clientRequests.createdAt)] : [desc(clientRequests.createdAt)]))
    .limit(300);

  const counts = await db
    .select({ status: clientRequests.status, n: sql<number>`count(*)::int` })
    .from(clientRequests)
    .where(eq(clientRequests.orgId, ctx.orgId))
    .groupBy(clientRequests.status);
  return ok({ rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) as Partial<Record<RequestStatus, number>> });
}

async function findRequest(db: Db, ctx: ServiceContext, id: string) {
  return (await db.select().from(clientRequests).where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, ctx.orgId))).limit(1))[0] ?? null;
}

/** Everything about one request for the team, including internal notes. */
export async function getRequest(db: Db, ctx: ServiceContext, id: string) {
  const rows = await db
    .select({ request: clientRequests, companyName: companies.name, projectName: deliveryProjects.name, assigneeName: users.name })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .leftJoin(users, eq(users.id, clientRequests.assigneeUserId))
    .where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, ctx.orgId)))
    .limit(1);
  const found = rows[0];
  if (!found) return fail("NOT_FOUND", "Request not found");
  const [events, projects] = await Promise.all([
    db.select().from(clientRequestEvents).where(eq(clientRequestEvents.requestId, id)).orderBy(asc(clientRequestEvents.createdAt)),
    db
      .select({ id: deliveryProjects.id, name: deliveryProjects.name })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.companyId, found.request.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .orderBy(asc(deliveryProjects.name)),
  ]);
  const { audioPath, ...request } = found.request;
  return ok({
    ...request,
    hasAudio: Boolean(audioPath),
    companyName: found.companyName,
    projectName: found.projectName,
    assigneeName: found.assigneeName,
    projects,
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      authorRole: e.authorRole,
      authorName: e.authorName,
      body: e.body,
      public: e.public,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      createdAt: e.createdAt,
    })),
  });
}
export type RequestDetail = Extract<Awaited<ReturnType<typeof getRequest>>, { ok: true }>["data"];

/** Team edits: correct the AI's reading, assign a developer, start work, or link a project. */
export async function updateRequest(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = requestPatchSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid change");
  const input = parsed.data;
  const row = await findRequest(db, ctx, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (!isOpen(row.status) && (input.status || input.assigneeUserId !== undefined)) return fail("CONFLICT", "This request is finished. The client can reopen it.");
  if (input.assigneeUserId && !(await isStaffMember(db, ctx.orgId, input.assigneeUserId))) return fail("NOT_FOUND", "Team member not found");
  if (input.projectId) {
    const p = await db
      .select({ id: deliveryProjects.id })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.id, input.projectId), eq(deliveryProjects.companyId, row.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .limit(1);
    if (p.length === 0) return fail("NOT_FOUND", "Project not found for this client");
  }

  const author: Author = { role: "TEAM", name: actorName, userId: ctx.userId };
  const now = new Date();
  const patch: Partial<typeof clientRequests.$inferInsert> = { updatedAt: now };
  if (input.kind) patch.kind = input.kind;
  if (input.priority) patch.priority = input.priority;
  if (input.title) patch.title = input.title;
  if (input.summary !== undefined) patch.summary = input.summary;
  if (input.projectId !== undefined) patch.projectId = input.projectId;
  if (input.assigneeUserId !== undefined) patch.assigneeUserId = input.assigneeUserId;

  // Assigning someone to, or correcting, a new request means the team has seen it.
  const nextStatus = input.status ?? (row.status === "NEW" && (input.assigneeUserId || input.kind || input.priority) ? "TRIAGED" : null);
  if (nextStatus && nextStatus !== row.status) {
    patch.status = nextStatus;
    patch.clientUpdatedAt = now;
  }
  await db.update(clientRequests).set(patch).where(eq(clientRequests.id, row.id));

  if (input.assigneeUserId !== undefined && input.assigneeUserId !== row.assigneeUserId) {
    const name = input.assigneeUserId ? (await db.select({ name: users.name }).from(users).where(eq(users.id, input.assigneeUserId)).limit(1))[0]?.name : null;
    await addEvent(db, ctx.orgId, row.id, author, { type: "ASSIGNED", body: name ? `Assigned to ${name}` : "Unassigned" });
  }
  if (patch.status) {
    const body = patch.status === "IN_PROGRESS" ? "The team has started working on this." : "The team has seen your request.";
    await addEvent(db, ctx.orgId, row.id, author, { type: "STATUS", body, public: true, from: row.status, to: patch.status });
  }
  await logActivity({ actorId: ctx.userId, action: "client_request.updated", module: "requests", entityType: "client_request", entityId: row.id, metadata: input }, db);
  return getRequest(db, ctx, row.id);
}

/** A note on the timeline. Public notes are shown to the client; internal ones stay with the team. */
export async function addRequestNote(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = requestNoteSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid note");
  const row = await findRequest(db, ctx, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  await addEvent(db, ctx.orgId, row.id, { role: "TEAM", name: actorName, userId: ctx.userId }, { type: "NOTE", body: parsed.data.body, public: parsed.data.public });
  const now = new Date();
  await db
    .update(clientRequests)
    .set({ updatedAt: now, ...(parsed.data.public ? { clientUpdatedAt: now } : {}) })
    .where(eq(clientRequests.id, row.id));
  await logActivity({ actorId: ctx.userId, action: "client_request.noted", module: "requests", entityType: "client_request", entityId: row.id }, db);
  return getRequest(db, ctx, row.id);
}

type ResolveOptions = { provider?: MailProvider | null };
export type ResolveEmail = { sent: boolean; to?: string; error?: string };

/**
 * The team finishes a request (or decides not to do it) and tells the client why. The client sees the note in the portal
 * and, when Gmail is connected, gets an email. An email that cannot be sent never undoes the resolution.
 */
export async function resolveRequest(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, options: ResolveOptions = {}) {
  const parsed = requestResolveSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid resolution");
  const { outcome, note, notify } = parsed.data;
  const row = await findRequest(db, ctx, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (!isOpen(row.status)) return fail("CONFLICT", "This request is already finished");

  const now = new Date();
  await db
    .update(clientRequests)
    .set({ status: outcome, resolutionNote: note, resolvedAt: now, clientUpdatedAt: now, updatedAt: now })
    .where(eq(clientRequests.id, row.id));
  await addEvent(db, ctx.orgId, row.id, { role: "TEAM", name: actorName, userId: ctx.userId }, { type: "RESOLVED", body: note, public: true, from: row.status, to: outcome });
  await logActivity({ actorId: ctx.userId, action: `client_request.${outcome.toLowerCase()}`, module: "requests", entityType: "client_request", entityId: row.id }, db);

  let email: ResolveEmail = { sent: false };
  if (notify) {
    const to = row.submittedBy ? (await db.select({ email: users.email }).from(users).where(eq(users.id, row.submittedBy)).limit(1))[0]?.email : undefined;
    if (!to) email = { sent: false, error: "No email address for the person who sent it" };
    else {
      try {
        const mail = await sendRequestUpdateMail(
          db,
          ctx,
          { requestId: row.id, companyId: row.companyId, to, title: row.title || "Your request", outcome, note, resolvedAt: now },
          options.provider === undefined ? {} : { provider: options.provider }
        );
        email = mail.ok
          ? { sent: mail.data.status === "SENT", to, error: mail.data.status === "SENT" ? undefined : (mail.data.lastError ?? "Queued; it will be retried") }
          : { sent: false, to, error: mail.error };
      } catch (error) {
        email = { sent: false, to, error: error instanceof Error ? error.message : "Email failed" };
      }
    }
  }
  const view = await getRequest(db, ctx, row.id);
  return view.ok ? ok({ ...view.data, email }) : view;
}

const taskPriority = (p: string) => (p === "URGENT" || p === "HIGH" ? "HIGH" : p === "LOW" ? "LOW" : "MEDIUM");
const kindTag: Record<RequestKind, string> = { BUG: "Bug", CHANGE: "Change", FEATURE: "Feature", MAINTENANCE: "Maintenance", QUESTION: "Question" };

/** Puts the request on a project's task board for the developers, linked both ways, and marks it in progress. */
export async function sendRequestToBoard(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = requestTaskSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid task");
  const row = await findRequest(db, ctx, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (!isOpen(row.status)) return fail("CONFLICT", "This request is already finished");
  if (row.taskId) return fail("CONFLICT", "This request is already on a task board");
  const projectId = parsed.data.projectId ?? row.projectId;
  if (!projectId) return fail("VALIDATION", "Choose the project whose board it goes on");
  const project = await db
    .select({ id: deliveryProjects.id })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.id, projectId), eq(deliveryProjects.companyId, row.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
    .limit(1);
  if (project.length === 0) return fail("NOT_FOUND", "Project not found for this client");

  const details = row.aiDetails ?? {};
  const description = [
    row.summary || row.body,
    details.steps?.length ? `\nSteps to reproduce:\n${details.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "",
    details.acceptance?.length ? `\nDone when:\n${details.acceptance.map((s) => `- ${s}`).join("\n")}` : "",
    `\nFrom client request /requests?open=${row.id}`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);

  const task = await createTask(db, ctx, projectId, {
    title: `[${kindTag[row.kind as RequestKind] ?? "Request"}] ${row.title || "Client request"}`.slice(0, 200),
    description,
    status: "TODO",
    priority: taskPriority(row.priority),
    dueDate: parsed.data.dueDate ?? null,
    assigneeId: parsed.data.assigneeId ?? null,
  });
  if (!task.ok) return task;

  const now = new Date();
  const toProgress = row.status !== "IN_PROGRESS";
  await db
    .update(clientRequests)
    .set({ taskId: task.data.id, projectId, updatedAt: now, ...(toProgress ? { status: "IN_PROGRESS", clientUpdatedAt: now } : {}) })
    .where(eq(clientRequests.id, row.id));
  const author: Author = { role: "TEAM", name: actorName, userId: ctx.userId };
  await addEvent(db, ctx.orgId, row.id, author, { type: "TASK", body: "Added to the project task board" });
  if (toProgress) await addEvent(db, ctx.orgId, row.id, author, { type: "STATUS", body: "The team has started working on this.", public: true, from: row.status, to: "IN_PROGRESS" });
  await logActivity(
    { actorId: ctx.userId, action: "client_request.task_created", module: "requests", entityType: "client_request", entityId: row.id, metadata: { taskId: task.data.id } },
    db
  );
  return getRequest(db, ctx, row.id);
}

/** The team asks the AI to read a request again (after a failure, or once a key is configured). */
export async function retriageRequest(db: Db, ctx: ServiceContext, id: string, triager?: Triager | null) {
  const row = await findRequest(db, ctx, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  const result = await runTriage(db, ctx.orgId, row.id, triager);
  if (!result.ok) return result;
  return getRequest(db, ctx, row.id);
}

/** The voice note, for the team to play back. */
export async function requestAudio(db: Db, ctx: ServiceContext, id: string, storage: Storage) {
  const row = await findRequest(db, ctx, id);
  if (!row || !row.audioPath) return fail("NOT_FOUND", "No voice note on this request");
  const bytes = await storage.get(AUDIO_BUCKET, row.audioPath);
  if (!bytes) return fail("NOT_FOUND", "The voice note file is missing");
  return ok({ bytes, type: row.audioType ?? "audio/webm" });
}

/** For the notification bell: requests nobody has looked at yet, and urgent ones still open. */
export async function requestNotices(db: Db, ctx: ServiceContext) {
  return db
    .select({ id: clientRequests.id, title: clientRequests.title, status: clientRequests.status, priority: clientRequests.priority, companyName: companies.name })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .where(
      and(
        eq(clientRequests.orgId, ctx.orgId),
        or(eq(clientRequests.status, "NEW"), and(inArray(clientRequests.status, [...openRequestStatuses]), eq(clientRequests.priority, "URGENT")))
      )
    )
    .orderBy(priorityOrder, desc(clientRequests.createdAt))
    .limit(20);
}
