import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import {
  canTeamMove,
  clientFeedbackSchema,
  clientRequestSchema,
  isOpenRequest,
  openRequestStatuses,
  requestAssignSchema,
  requestDeclineSchema,
  requestKindLabels,
  requestListQuerySchema,
  requestMessageSchema,
  requestPatchSchema,
  requestRef,
  requestResolveSchema,
  requestStatusLabels,
  requestStatusSchema,
  teamMessageSchema,
  AUDIO_TYPES,
  MAX_AUDIO_BYTES,
  type RequestKind,
  type RequestStatus,
} from "@/lib/schemas/client-requests";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import { runTriage, KEYWORDS, type RequestClassifier, type TriageOutcome } from "@/server/lib/ai/classify";
import type { MailProvider } from "@/server/lib/mail/provider";
import { requestUpdate } from "@/server/lib/mail/templates";
import { allowRequest } from "@/server/lib/rate-limit";
import { fail, ok, type Result } from "@/server/lib/result";
import { supabaseStorage, type Storage } from "@/server/lib/storage";
import { logActivity } from "@/server/services/activity";
import type { ServiceContext } from "@/server/services/companies";
import { queueRequestUpdate } from "@/server/services/outbound-mail";
import { createTask, updateTask } from "@/server/services/project-tasks";
import { isStaffMember } from "@/server/services/staff";
import type { AuthedUser } from "@/server/session-user";

/**
 * Client requests (see docs/CLIENT-REQUESTS.md). A client sends a text or voice note from the portal, AI triage files
 * it, the dev team (staff on /requests, freelancers on /me) works on it, and the client sees every update.
 */
const { clientRequests, clientRequestEvents, companies, deliveryProjects, legacyFreelancers, user: users } = schema;

export const AUDIO_BUCKET = "client-voice-notes";
/** Requests one client sign-in may send per hour. */
export const REQUESTS_PER_HOUR = 20;

export type RequestDeps = {
  classifier?: RequestClassifier;
  storage?: Storage;
  /** undefined: use the connected Gmail, null: send no email. */
  mail?: MailProvider | null;
};

type RequestRow = typeof clientRequests.$inferSelect;
type EventRow = typeof clientRequestEvents.$inferSelect;
type AuthorRole = "CLIENT" | "TEAM" | "FREELANCER" | "SYSTEM";
type Actor = { ctx: ServiceContext; role: AuthorRole; name: string };

const ctxOf = (u: AuthedUser): ServiceContext => ({ orgId: u.orgId, userId: u.id });
const firstIssue = (e: { issues: { message: string }[] }, fallback: string) => e.issues[0]?.message ?? fallback;
const readOnly = (u: AuthedUser) => (u.previewReadOnly ? fail("FORBIDDEN", "This is a read-only preview of a real account. Nothing can be changed.") : null);
const mimeOf = (raw: string) => raw.split(";")[0].trim().toLowerCase();

/* --------------------------------- helpers --------------------------------- */

async function addEvent(
  db: Db,
  req: Pick<RequestRow, "id" | "orgId">,
  actor: { role: AuthorRole; name: string; userId?: string | null },
  event: { kind: string; body?: string; status?: RequestStatus | null; internal?: boolean }
): Promise<EventRow> {
  const [row] = await db
    .insert(clientRequestEvents)
    .values({
      orgId: req.orgId,
      requestId: req.id,
      kind: event.kind,
      authorRole: actor.role,
      authorName: actor.name.slice(0, 200),
      authorUserId: actor.userId ?? null,
      body: event.body ?? "",
      status: event.status ?? null,
      internal: event.internal ?? false,
    })
    .returning();
  return row;
}

async function findRequest(db: Db, orgId: string, id: string): Promise<RequestRow | null> {
  const rows = await db.select().from(clientRequests).where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, orgId))).limit(1);
  return rows[0] ?? null;
}

async function setFields(db: Db, id: string, fields: Partial<typeof clientRequests.$inferInsert>) {
  const [row] = await db.update(clientRequests).set({ ...fields, updatedAt: new Date() }).where(eq(clientRequests.id, id)).returning();
  return row;
}

/** Email the person who sent the request. Never fails the action: the update is in the portal either way. */
async function emailClient(db: Db, ctx: ServiceContext, req: RequestRow, event: EventRow, headline: string, body: string, deps: RequestDeps) {
  if (!req.submittedByEmail || deps.mail === null) return;
  try {
    const content = requestUpdate({ ref: requestRef(req.ref), title: req.title || "your request", headline, body });
    await queueRequestUpdate(
      db,
      ctx,
      { to: req.submittedByEmail, ...content, eventId: event.id, requestId: req.id, companyId: req.companyId },
      deps.mail === undefined ? {} : { provider: deps.mail }
    );
  } catch {
    // Mail problems show in the Settings outbox; the request itself is saved.
  }
}

const extFor = (mime: string) => (mime.includes("webm") ? "webm" : mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : mime.includes("wav") ? "wav" : "m4a");

async function storeAudio(storage: Storage, path: string, body: Buffer, mime: string) {
  try {
    await storage.put(AUDIO_BUCKET, path, body, mime);
  } catch (error) {
    if (!storage.ensureBucket) throw error;
    await storage.ensureBucket(AUDIO_BUCKET);
    await storage.put(AUDIO_BUCKET, path, body, mime);
  }
}

/** Apply a triage outcome. Claude's triage marks the request reviewed; the keyword fallback leaves it NEW for a person to check. */
function triageFields(outcome: TriageOutcome, current: RequestStatus) {
  const t = outcome.triage;
  const byAi = outcome.triagedBy !== KEYWORDS;
  return {
    kind: t.kind,
    priority: t.priority,
    language: t.language,
    title: t.title,
    summary: t.summary,
    triagedBy: outcome.triagedBy,
    triage: { confidence: t.confidence, questions: t.questions, area: t.area, fallbackReason: outcome.fallbackReason, at: new Date().toISOString() },
    status: (current === "NEW" && byAi ? "TRIAGED" : current) as RequestStatus,
  };
}

async function triageInputFor(db: Db, req: Pick<RequestRow, "companyId" | "orgId" | "message" | "transcript" | "channel">) {
  const [company, projects] = await Promise.all([
    db.select({ name: companies.name }).from(companies).where(eq(companies.id, req.companyId)).limit(1),
    db
      .select({ name: deliveryProjects.name })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.companyId, req.companyId), eq(deliveryProjects.orgId, req.orgId))),
  ]);
  return {
    message: req.message,
    transcript: req.transcript,
    channel: (req.channel === "VOICE" ? "VOICE" : "TEXT") as "VOICE" | "TEXT",
    companyName: company[0]?.name,
    projectNames: projects.map((p) => p.name),
  };
}

const triageNote = (o: TriageOutcome) =>
  `${o.triagedBy === KEYWORDS ? "Filed by keywords (not checked by AI)" : `Filed by AI (${o.triagedBy})`}: ${requestKindLabels[o.triage.kind]}, ${o.triage.priority.toLowerCase()} priority, ${Math.round(o.triage.confidence * 100)}% sure.${o.fallbackReason ? ` ${o.fallbackReason}.` : ""}`;

async function projectOfClient(db: Db, orgId: string, companyId: string, projectId: string) {
  const rows = await db
    .select({ id: deliveryProjects.id })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.id, projectId), eq(deliveryProjects.companyId, companyId), eq(deliveryProjects.orgId, orgId)))
    .limit(1);
  return rows.length > 0;
}

/* --------------------------------- client ---------------------------------- */

const NO_CLIENT = "No client record is linked to this sign-in. Ask the team to link it.";

export type NewClientRequest = {
  message?: unknown;
  transcript?: unknown;
  projectId?: unknown;
  audioSeconds?: unknown;
  audio?: { body: Buffer; mime: string } | null;
};

/** A client sends a text or voice note. Saved first, then triaged; a triage failure never loses the message. */
export async function createClientRequest(db: Db, u: AuthedUser, input: NewClientRequest, deps: RequestDeps = {}): Promise<Result<ClientRequestView>> {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const refused = readOnly(u);
  if (refused) return refused;

  const parsed = clientRequestSchema.safeParse({
    message: input.message ?? "",
    transcript: input.transcript || undefined,
    projectId: input.projectId || null,
    audioSeconds: input.audioSeconds || undefined,
  });
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid request"));
  const { message, transcript, projectId, audioSeconds } = parsed.data;
  const audio = input.audio ?? null;
  if (!message && !transcript && !audio) return fail("VALIDATION", "Type a message or record a voice note");
  if (audio) {
    if (!(AUDIO_TYPES as readonly string[]).includes(mimeOf(audio.mime))) return fail("VALIDATION", "That audio format is not supported");
    if (audio.body.length === 0) return fail("VALIDATION", "The voice note is empty");
    if (audio.body.length > MAX_AUDIO_BYTES) return fail("VALIDATION", "The voice note is too long. Keep it under about 5 minutes.");
  }

  const orgId = u.orgId;
  const company = await db.select({ id: companies.id }).from(companies).where(and(eq(companies.id, companyId), eq(companies.orgId, orgId))).limit(1);
  if (company.length === 0) return fail("NOT_FOUND", NO_CLIENT);
  if (projectId && !(await projectOfClient(db, orgId, companyId, projectId))) return fail("NOT_FOUND", "Project not found");
  if (!(await allowRequest(db, `client-request:${u.id}`, { limit: REQUESTS_PER_HOUR, windowSeconds: 3600 }))) {
    return fail("CONFLICT", "You have sent a lot of requests in the last hour. Please wait a little and try again.");
  }

  const id = newId();
  let audioPath: string | null = null;
  if (audio) {
    audioPath = `${orgId}/${id}.${extFor(mimeOf(audio.mime))}`;
    try {
      await storeAudio(deps.storage ?? supabaseStorage, audioPath, audio.body, mimeOf(audio.mime));
    } catch {
      return fail("CONFLICT", "The voice note could not be saved. Please try again, or type your message.");
    }
  }

  const values = {
    id,
    orgId,
    companyId,
    projectId: projectId ?? null,
    channel: audio ? "VOICE" : "TEXT",
    message,
    transcript: transcript ?? null,
    audioPath,
    audioMime: audio ? mimeOf(audio.mime) : null,
    audioBytes: audio ? audio.body.length : null,
    audioSeconds: audio ? (audioSeconds ?? null) : null,
    submittedByUserId: u.id,
    submittedByName: u.name,
    submittedByEmail: u.email || null,
  };
  // The next reference number for this organisation; the unique index catches two clients sending at the same moment.
  let row: RequestRow | null = null;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    try {
      [row] = await db
        .insert(clientRequests)
        .values({ ...values, ref: sql`(select coalesce(max(${clientRequests.ref}), 0) + 1 from ${clientRequests} where ${clientRequests.orgId} = ${orgId})` })
        .returning();
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  if (!row) return fail("CONFLICT", "The request could not be saved. Please try again.");

  await addEvent(db, row, { role: "CLIENT", name: u.name, userId: u.id }, { kind: "CREATED", body: message, status: "NEW" });

  const outcome = await runTriage(await triageInputFor(db, row), deps.classifier);
  const fields = triageFields(outcome, "NEW");
  row = await setFields(db, row.id, fields);
  await addEvent(db, row, { role: "SYSTEM", name: "AI triage" }, { kind: "TRIAGED", body: triageNote(outcome), status: fields.status, internal: true });

  await logActivity(
    { actorId: u.id, action: "client_request.created", module: "requests", entityType: "client_request", entityId: row.id, metadata: { kind: row.kind, channel: row.channel, triagedBy: row.triagedBy } },
    db
  );
  return ok(await clientView(db, row));
}

export type ClientRequestView = Awaited<ReturnType<typeof clientView>>;

/** What a client sees. People on our side appear as "Reshuffle team"; internal notes never leave the dashboard. */
async function clientView(db: Db, row: RequestRow, eventRows?: EventRow[], projectName?: string | null) {
  const events =
    eventRows ??
    (await db
      .select()
      .from(clientRequestEvents)
      .where(and(eq(clientRequestEvents.requestId, row.id), eq(clientRequestEvents.internal, false)))
      .orderBy(asc(clientRequestEvents.createdAt)));
  return {
    id: row.id,
    ref: requestRef(row.ref),
    channel: row.channel,
    message: row.message,
    transcript: row.transcript,
    hasAudio: row.audioPath !== null,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    status: row.status,
    resolution: row.resolution,
    projectId: row.projectId,
    projectName: projectName ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resolvedAt: row.resolvedAt,
    events: events
      .filter((e) => !e.internal)
      .map((e) => ({
        id: e.id,
        kind: e.kind,
        status: e.status,
        body: e.body,
        createdAt: e.createdAt,
        author: e.authorRole === "CLIENT" ? e.authorName || "You" : "Reshuffle team",
        fromClient: e.authorRole === "CLIENT",
      })),
  };
}

/** Every request from the client's company (anyone signed in for that company sees them all), newest first. */
export async function listClientRequests(db: Db, u: AuthedUser) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const rows = await db
    .select({ request: clientRequests, projectName: deliveryProjects.name })
    .from(clientRequests)
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .where(and(eq(clientRequests.companyId, companyId), eq(clientRequests.orgId, u.orgId)))
    .orderBy(desc(clientRequests.createdAt))
    .limit(200);
  const ids = rows.map((r) => r.request.id);
  const events = ids.length
    ? await db
        .select()
        .from(clientRequestEvents)
        .where(and(inArray(clientRequestEvents.requestId, ids), eq(clientRequestEvents.internal, false)))
        .orderBy(asc(clientRequestEvents.createdAt))
    : [];
  const byRequest = new Map<string, EventRow[]>();
  for (const e of events) byRequest.set(e.requestId, [...(byRequest.get(e.requestId) ?? []), e]);
  const projects = await db
    .select({ id: deliveryProjects.id, name: deliveryProjects.name })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.companyId, companyId), eq(deliveryProjects.orgId, u.orgId), inArray(deliveryProjects.status, ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED"])))
    .orderBy(asc(deliveryProjects.name));
  const requests = await Promise.all(rows.map((r) => clientView(db, r.request, byRequest.get(r.request.id) ?? [], r.projectName)));
  return ok({ requests, projects });
}

async function clientOwned(db: Db, u: AuthedUser, id: string) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return null;
  const req = await findRequest(db, u.orgId, id);
  return req && req.companyId === companyId ? req : null;
}

/** The client confirms a resolved request is fixed (closed) or says it is still a problem (reopened, back to the developer). */
export async function clientFeedback(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const refused = readOnly(u);
  if (refused) return refused;
  const parsed = clientFeedbackSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid reply"));
  const req = await clientOwned(db, u, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (req.status !== "RESOLVED") return fail("CONFLICT", "Only a resolved request can be confirmed or reopened");
  const client = { role: "CLIENT" as const, name: u.name, userId: u.id };
  let row: RequestRow;
  if (parsed.data.fixed) {
    row = await setFields(db, req.id, { status: "CLOSED", closedAt: new Date() });
    await addEvent(db, row, client, { kind: "CLOSED", body: parsed.data.body || "Confirmed fixed.", status: "CLOSED" });
  } else {
    const back: RequestStatus = req.assigneeUserId || req.assigneeFreelancerId ? "ASSIGNED" : "TRIAGED";
    row = await setFields(db, req.id, { status: back, resolvedAt: null });
    await addEvent(db, row, client, { kind: "REOPENED", body: parsed.data.body, status: back });
  }
  await logActivity({ actorId: u.id, action: parsed.data.fixed ? "client_request.closed" : "client_request.reopened", module: "requests", entityType: "client_request", entityId: req.id }, db);
  return ok(await clientView(db, row));
}

/** A follow-up message from the client on any request that is not closed. */
export async function clientMessage(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const refused = readOnly(u);
  if (refused) return refused;
  const parsed = requestMessageSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid message"));
  const req = await clientOwned(db, u, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (req.status === "CLOSED") return fail("CONFLICT", "This request is closed. Send a new one instead.");
  await addEvent(db, req, { role: "CLIENT", name: u.name, userId: u.id }, { kind: "COMMENT", body: parsed.data.body });
  const row = await setFields(db, req.id, {});
  return ok(await clientView(db, row));
}

/* ---------------------------------- audio ---------------------------------- */

/** The voice note, for the client who owns it, any team member, or the freelancer it is assigned to. */
export async function getRequestAudio(db: Db, u: AuthedUser, id: string, storage: Storage = supabaseStorage) {
  const req = await findRequest(db, u.orgId, id);
  const allowed =
    req &&
    (u.role === "CLIENT"
      ? !!u.links.companyId && req.companyId === u.links.companyId
      : u.role === "FREELANCER"
        ? !!u.links.freelancerId && req.assigneeFreelancerId === u.links.freelancerId
        : u.role === "ADMIN" || u.role === "MANAGER" || u.role === "MEMBER");
  if (!req || !allowed || !req.audioPath) return fail("NOT_FOUND", "Voice note not found");
  const body = await storage.get(AUDIO_BUCKET, req.audioPath);
  if (!body) return fail("NOT_FOUND", "Voice note not found");
  return ok({ body, mime: req.audioMime ?? "audio/webm" });
}

/* ---------------------------------- team ----------------------------------- */

async function names(db: Db, rows: Pick<RequestRow, "assigneeUserId" | "assigneeFreelancerId">[]) {
  const userIds = [...new Set(rows.map((r) => r.assigneeUserId).filter((v): v is string => !!v))];
  const flIds = [...new Set(rows.map((r) => r.assigneeFreelancerId).filter((v): v is string => !!v))];
  const [us, fls] = await Promise.all([
    userIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : Promise.resolve([]),
    flIds.length
      ? db.select({ id: legacyFreelancers.id, name: legacyFreelancers.freelancer }).from(legacyFreelancers).where(inArray(legacyFreelancers.id, flIds))
      : Promise.resolve([]),
  ]);
  return { users: new Map(us.map((x) => [x.id, x.name])), freelancers: new Map(fls.map((x) => [x.id, x.name])) };
}

const assigneeName = (r: Pick<RequestRow, "assigneeUserId" | "assigneeFreelancerId">, n: Awaited<ReturnType<typeof names>>) =>
  r.assigneeUserId
    ? (n.users.get(r.assigneeUserId) ?? "Team member")
    : r.assigneeFreelancerId
      ? (n.freelancers.get(r.assigneeFreelancerId) ?? "Freelancer")
      : null;

/** The team's list: open requests by default, urgent first, then oldest first. */
export async function listRequests(db: Db, ctx: ServiceContext, query: unknown) {
  const parsed = requestListQuerySchema.safeParse(query ?? {});
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid filter"));
  const q = parsed.data;
  const statusFilter =
    q.status === "ALL" ? undefined : q.status === "OPEN" ? inArray(clientRequests.status, [...openRequestStatuses]) : eq(clientRequests.status, q.status);
  const refSearch = q.q && /^req-?\d+$/i.test(q.q) ? Number(q.q.replace(/\D/g, "")) : null;
  const rows = await db
    .select({ request: clientRequests, companyName: companies.name, projectName: deliveryProjects.name })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .where(
      and(
        eq(clientRequests.orgId, ctx.orgId),
        statusFilter,
        q.kind ? eq(clientRequests.kind, q.kind) : undefined,
        q.companyId ? eq(clientRequests.companyId, q.companyId) : undefined,
        q.assignee === "me" ? eq(clientRequests.assigneeUserId, ctx.userId) : undefined,
        q.assignee === "unassigned" ? and(isNull(clientRequests.assigneeUserId), isNull(clientRequests.assigneeFreelancerId)) : undefined,
        refSearch !== null
          ? eq(clientRequests.ref, refSearch)
          : q.q
            ? or(
                ilike(clientRequests.title, `%${q.q}%`),
                ilike(clientRequests.message, `%${q.q}%`),
                ilike(clientRequests.transcript, `%${q.q}%`),
                ilike(companies.name, `%${q.q}%`)
              )
            : undefined
      )
    )
    .orderBy(sql`case ${clientRequests.priority} when 'URGENT' then 0 when 'HIGH' then 1 when 'MEDIUM' then 2 else 3 end`, asc(clientRequests.createdAt))
    .limit(q.limit);
  const n = await names(db, rows.map((r) => r.request));
  const counts = await db
    .select({ status: clientRequests.status, count: sql<number>`count(*)::int` })
    .from(clientRequests)
    .where(eq(clientRequests.orgId, ctx.orgId))
    .groupBy(clientRequests.status);
  return ok({
    requests: rows.map(({ request: r, companyName, projectName }) => ({
      id: r.id,
      ref: requestRef(r.ref),
      companyId: r.companyId,
      companyName,
      projectName,
      channel: r.channel,
      kind: r.kind,
      priority: r.priority,
      language: r.language,
      title: r.title || r.message.slice(0, 80) || "Voice note",
      status: r.status,
      aiChecked: r.triagedBy !== null && r.triagedBy !== KEYWORDS,
      assignee: assigneeName(r, n),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })),
    counts: Object.fromEntries(counts.map((c) => [c.status, c.count])) as Partial<Record<RequestStatus, number>>,
  });
}

/** One request with its whole timeline, for the team. */
export async function getRequest(db: Db, ctx: ServiceContext, id: string) {
  const rows = await db
    .select({ request: clientRequests, companyName: companies.name, projectName: deliveryProjects.name })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, ctx.orgId)))
    .limit(1);
  const found = rows[0];
  if (!found) return fail("NOT_FOUND", "Request not found");
  const r = found.request;
  const [events, n, projects] = await Promise.all([
    db.select().from(clientRequestEvents).where(eq(clientRequestEvents.requestId, r.id)).orderBy(asc(clientRequestEvents.createdAt)),
    names(db, [r]),
    db
      .select({ id: deliveryProjects.id, name: deliveryProjects.name })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.companyId, r.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .orderBy(asc(deliveryProjects.name)),
  ]);
  return ok({
    ...r,
    refLabel: requestRef(r.ref),
    companyName: found.companyName,
    projectName: found.projectName,
    hasAudio: r.audioPath !== null,
    aiChecked: r.triagedBy !== null && r.triagedBy !== KEYWORDS,
    assignee: assigneeName(r, n),
    projects,
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      status: e.status,
      body: e.body,
      internal: e.internal,
      authorRole: e.authorRole,
      authorName: e.authorName,
      createdAt: e.createdAt,
    })),
  });
}
export type RequestDetail = Extract<Awaited<ReturnType<typeof getRequest>>, { ok: true }>["data"];

const team = (u: AuthedUser): Actor => ({ ctx: ctxOf(u), role: "TEAM", name: u.name });

/** Correct the triage, the transcript or the project. A person editing a NEW request counts as reviewing it. */
export async function updateRequest(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const parsed = requestPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid change"));
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  const patch = parsed.data;
  if (Object.keys(patch).length === 0) return fail("VALIDATION", "Nothing to change");
  if (patch.projectId && !(await projectOfClient(db, u.orgId, req.companyId, patch.projectId))) return fail("NOT_FOUND", "That project is not one of this client's");
  const triageChanged = ["kind", "priority", "title", "summary", "language"].some((k) => k in patch);
  const row = await setFields(db, req.id, {
    ...patch,
    ...(triageChanged && (req.triagedBy === KEYWORDS || !req.triagedBy) ? { triagedBy: "TEAM" } : {}),
    ...(triageChanged && req.status === "NEW" ? { status: "TRIAGED" } : {}),
  });
  await addEvent(
    db,
    row,
    { role: "TEAM", name: u.name, userId: u.id },
    { kind: "STATUS", body: `Edited ${Object.keys(patch).join(", ")}`, status: row.status as RequestStatus, internal: true }
  );
  await logActivity({ actorId: u.id, action: "client_request.updated", module: "requests", entityType: "client_request", entityId: req.id, metadata: { fields: Object.keys(patch) } }, db);
  return getRequest(db, ctxOf(u), req.id);
}

/** Run AI triage again, for example after the team typed the transcript of a voice note. */
export async function retriageRequest(db: Db, u: AuthedUser, id: string, deps: RequestDeps = {}) {
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (!req.message && !req.transcript) return fail("VALIDATION", "Type the transcript of the voice note first");
  const outcome = await runTriage(await triageInputFor(db, req), deps.classifier);
  const row = await setFields(db, req.id, triageFields(outcome, req.status as RequestStatus));
  await addEvent(db, row, { role: "SYSTEM", name: "AI triage" }, { kind: "TRIAGED", body: triageNote(outcome), status: row.status as RequestStatus, internal: true });
  return getRequest(db, ctxOf(u), req.id);
}

/** Give the request to a team member or a freelancer (or nobody). A NEW or reviewed request moves to ASSIGNED. */
export async function assignRequest(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const parsed = requestAssignSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid assignment"));
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (!isOpenRequest(req.status)) return fail("CONFLICT", "This request is no longer open");
  const userId = parsed.data.assigneeUserId ?? null;
  const freelancerId = parsed.data.assigneeFreelancerId ?? null;
  if (userId && !(await isStaffMember(db, u.orgId, userId))) return fail("NOT_FOUND", "Team member not found");
  if (freelancerId) {
    const exists = await db.select({ id: legacyFreelancers.id }).from(legacyFreelancers).where(eq(legacyFreelancers.id, freelancerId)).limit(1);
    if (exists.length === 0) return fail("NOT_FOUND", "Freelancer not found");
  }
  const assigned = !!(userId || freelancerId);
  const current = req.status as RequestStatus;
  const status: RequestStatus =
    assigned && (current === "NEW" || current === "TRIAGED") ? "ASSIGNED" : !assigned && current === "ASSIGNED" ? "TRIAGED" : current;
  const row = await setFields(db, req.id, { assigneeUserId: userId, assigneeFreelancerId: freelancerId, status });
  const n = await names(db, [row]);
  const actor = { role: "TEAM" as const, name: u.name, userId: u.id };
  await addEvent(db, row, actor, { kind: "ASSIGNED", body: assigned ? `Assigned to ${assigneeName(row, n)}` : "Unassigned", status, internal: true });
  if (status !== current) await addEvent(db, row, actor, { kind: "STATUS", status });
  // Keep the task board in step when the request is already on it.
  if (req.taskId && freelancerId !== req.assigneeFreelancerId) await updateTask(db, ctxOf(u), req.taskId, { assigneeId: freelancerId });
  await logActivity({ actorId: u.id, action: "client_request.assigned", module: "requests", entityType: "client_request", entityId: req.id, metadata: { userId, freelancerId } }, db);
  return getRequest(db, ctxOf(u), req.id);
}

async function moveStatus(db: Db, actor: Actor, req: RequestRow, to: RequestStatus, note: string): Promise<Result<RequestRow>> {
  const from = req.status as RequestStatus;
  if (!canTeamMove(from, to)) {
    return fail("CONFLICT", `A request that is ${requestStatusLabels[from].toLowerCase()} cannot move to ${requestStatusLabels[to].toLowerCase()}`);
  }
  const row = await setFields(db, req.id, { status: to, ...(from === "RESOLVED" ? { resolvedAt: null } : {}) });
  await addEvent(db, row, { role: actor.role, name: actor.name, userId: actor.ctx.userId }, { kind: "STATUS", status: to, body: note });
  await logActivity({ actorId: actor.ctx.userId, action: "client_request.status", module: "requests", entityType: "client_request", entityId: req.id, metadata: { from, to } }, db);
  return ok(row);
}

export async function setRequestStatus(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const parsed = requestStatusSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid status"));
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (parsed.data.status === "RESOLVED" || parsed.data.status === "DECLINED") return fail("VALIDATION", "Resolve or decline with a note for the client");
  if (parsed.data.status === "CLOSED") return fail("VALIDATION", "The client closes a request by confirming the fix");
  const moved = await moveStatus(db, team(u), req, parsed.data.status, parsed.data.note);
  if (!moved.ok) return moved;
  return getRequest(db, ctxOf(u), req.id);
}

async function resolve(db: Db, actor: Actor, req: RequestRow, raw: unknown, deps: RequestDeps): Promise<Result<RequestRow>> {
  const parsed = requestResolveSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid resolution"));
  if (!isOpenRequest(req.status)) return fail("CONFLICT", "Only an open request can be resolved");
  const row = await setFields(db, req.id, { status: "RESOLVED", resolution: parsed.data.resolution, resolvedAt: new Date() });
  const event = await addEvent(db, row, { role: actor.role, name: actor.name, userId: actor.ctx.userId }, { kind: "RESOLVED", body: parsed.data.resolution, status: "RESOLVED" });
  if (req.taskId) await updateTask(db, actor.ctx, req.taskId, { status: "COMPLETED" });
  await logActivity({ actorId: actor.ctx.userId, action: "client_request.resolved", module: "requests", entityType: "client_request", entityId: req.id }, db);
  await emailClient(db, actor.ctx, row, event, "We have resolved it", parsed.data.resolution, deps);
  return ok(row);
}

export async function resolveRequest(db: Db, u: AuthedUser, id: string, raw: unknown, deps: RequestDeps = {}) {
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  const done = await resolve(db, team(u), req, raw, deps);
  if (!done.ok) return done;
  return getRequest(db, ctxOf(u), req.id);
}

/** Say no, with a reason the client sees. The team can bring a declined request back later. */
export async function declineRequest(db: Db, u: AuthedUser, id: string, raw: unknown, deps: RequestDeps = {}) {
  const parsed = requestDeclineSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid reason"));
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (!isOpenRequest(req.status)) return fail("CONFLICT", "Only an open request can be declined");
  const row = await setFields(db, req.id, { status: "DECLINED", resolution: parsed.data.reason });
  const event = await addEvent(db, row, { role: "TEAM", name: u.name, userId: u.id }, { kind: "DECLINED", body: parsed.data.reason, status: "DECLINED" });
  await logActivity({ actorId: u.id, action: "client_request.declined", module: "requests", entityType: "client_request", entityId: req.id }, db);
  await emailClient(db, ctxOf(u), row, event, "An update on your request", parsed.data.reason, deps);
  return getRequest(db, ctxOf(u), req.id);
}

/** A reply to the client, or an internal note the client never sees. */
export async function addTeamMessage(db: Db, u: AuthedUser, id: string, raw: unknown, deps: RequestDeps = {}) {
  const parsed = teamMessageSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid message"));
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  const event = await addEvent(db, req, { role: "TEAM", name: u.name, userId: u.id }, { kind: "COMMENT", body: parsed.data.body, internal: parsed.data.internal });
  const row = await setFields(db, req.id, {});
  if (!parsed.data.internal) await emailClient(db, ctxOf(u), row, event, "A reply from the team", parsed.data.body, deps);
  return getRequest(db, ctxOf(u), req.id);
}

const taskPriority: Record<string, "LOW" | "MEDIUM" | "HIGH"> = { URGENT: "HIGH", HIGH: "HIGH", MEDIUM: "MEDIUM", LOW: "LOW" };

/** Put the request on its project's task board (assigned to the request's freelancer, if any). */
export async function sendToTaskBoard(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const req = await findRequest(db, u.orgId, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  if (req.taskId) return fail("CONFLICT", "This request is already on the task board");
  if (!isOpenRequest(req.status)) return fail("CONFLICT", "This request is no longer open");
  const body = (raw ?? {}) as { projectId?: unknown };
  const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : req.projectId;
  if (!projectId) return fail("VALIDATION", "Choose the project first");
  if (!(await projectOfClient(db, u.orgId, req.companyId, projectId))) return fail("NOT_FOUND", "That project is not one of this client's");
  const ctx = ctxOf(u);
  const task = await createTask(db, ctx, projectId, {
    title: `${requestRef(req.ref)}: ${req.title || "Client request"}`.slice(0, 200),
    description: [`${requestKindLabels[req.kind as RequestKind] ?? "Request"} sent by the client from the portal.`, req.summary || req.message || req.transcript || ""]
      .join("\n\n")
      .slice(0, 4000),
    status: "TODO",
    priority: taskPriority[req.priority] ?? "MEDIUM",
    assigneeId: req.assigneeFreelancerId,
  });
  if (!task.ok) return task;
  const row = await setFields(db, req.id, { taskId: task.data.id, projectId });
  await addEvent(db, row, { role: "TEAM", name: u.name, userId: u.id }, { kind: "TASK", body: "Added to the project task board", internal: true });
  await logActivity({ actorId: u.id, action: "client_request.task_created", module: "requests", entityType: "client_request", entityId: req.id, metadata: { taskId: task.data.id } }, db);
  return getRequest(db, ctx, req.id);
}

/** For the bell: requests nobody has picked up yet (received or reviewed, not assigned). */
export async function requestNotices(db: Db, orgId: string) {
  const rows = await db
    .select({
      id: clientRequests.id,
      ref: clientRequests.ref,
      title: clientRequests.title,
      status: clientRequests.status,
      priority: clientRequests.priority,
      companyName: companies.name,
      createdAt: clientRequests.createdAt,
    })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .where(and(eq(clientRequests.orgId, orgId), inArray(clientRequests.status, ["NEW", "TRIAGED"])))
    .orderBy(desc(clientRequests.createdAt))
    .limit(20);
  return rows.map((r) => ({ ...r, refLabel: requestRef(r.ref) }));
}

/* -------------------------------- freelancer -------------------------------- */

const NO_FREELANCER = "No freelancer record is linked to this sign-in. Ask the team to link it.";

/** Requests assigned to this freelancer: open ones, and others changed in the last 30 days. No client contact details. */
export async function listFreelancerRequests(db: Db, u: AuthedUser) {
  const freelancerId = u.links.freelancerId;
  if (u.role !== "FREELANCER" || !freelancerId) return fail("NOT_FOUND", NO_FREELANCER);
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const rows = await db
    .select({ request: clientRequests, companyName: companies.name, projectName: deliveryProjects.name })
    .from(clientRequests)
    .innerJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .where(
      and(
        eq(clientRequests.orgId, u.orgId),
        eq(clientRequests.assigneeFreelancerId, freelancerId),
        or(inArray(clientRequests.status, [...openRequestStatuses]), sql`${clientRequests.updatedAt} >= ${since}`)
      )
    )
    .orderBy(desc(clientRequests.updatedAt))
    .limit(100);
  const ids = rows.map((r) => r.request.id);
  const events = ids.length
    ? await db
        .select()
        .from(clientRequestEvents)
        .where(and(inArray(clientRequestEvents.requestId, ids), eq(clientRequestEvents.internal, false)))
        .orderBy(asc(clientRequestEvents.createdAt))
    : [];
  return ok(
    rows.map(({ request: r, companyName, projectName }) => ({
      id: r.id,
      ref: requestRef(r.ref),
      companyName,
      projectName,
      kind: r.kind,
      priority: r.priority,
      title: r.title,
      summary: r.summary,
      message: r.message,
      transcript: r.transcript,
      hasAudio: r.audioPath !== null,
      status: r.status,
      resolution: r.resolution,
      createdAt: r.createdAt,
      events: events
        .filter((e) => e.requestId === r.id)
        .map((e) => ({ id: e.id, kind: e.kind, status: e.status, body: e.body, createdAt: e.createdAt, author: e.authorRole === "CLIENT" ? "Client" : e.authorName || "Team" })),
    }))
  );
}

async function freelancerOwned(db: Db, u: AuthedUser, id: string) {
  const freelancerId = u.links.freelancerId;
  if (u.role !== "FREELANCER" || !freelancerId) return null;
  const req = await findRequest(db, u.orgId, id);
  return req && req.assigneeFreelancerId === freelancerId ? req : null;
}

/** A freelancer starts work, resolves with a note for the client, or replies on the thread. */
export async function freelancerAction(db: Db, u: AuthedUser, id: string, raw: unknown, deps: RequestDeps = {}) {
  const refused = readOnly(u);
  if (refused) return refused;
  const req = await freelancerOwned(db, u, id);
  if (!req) return fail("NOT_FOUND", "Request not found");
  const body = (raw ?? {}) as { action?: unknown; resolution?: unknown; body?: unknown };
  const actor: Actor = { ctx: ctxOf(u), role: "FREELANCER", name: u.name };
  if (body.action === "start") {
    const moved = await moveStatus(db, actor, req, "IN_PROGRESS", "");
    return moved.ok ? ok({ id: req.id, status: moved.data.status }) : moved;
  }
  if (body.action === "resolve") {
    const done = await resolve(db, actor, req, { resolution: body.resolution }, deps);
    return done.ok ? ok({ id: req.id, status: done.data.status }) : done;
  }
  if (body.action === "message") {
    const parsed = requestMessageSchema.safeParse({ body: body.body });
    if (!parsed.success) return fail("VALIDATION", firstIssue(parsed.error, "Invalid message"));
    if (req.status === "CLOSED") return fail("CONFLICT", "This request is closed");
    const event = await addEvent(db, req, { role: "FREELANCER", name: u.name, userId: u.id }, { kind: "COMMENT", body: parsed.data.body });
    const row = await setFields(db, req.id, {});
    await emailClient(db, actor.ctx, row, event, "A reply from the team", parsed.data.body, deps);
    return ok({ id: req.id, status: row.status });
  }
  return fail("VALIDATION", "Unknown action");
}
