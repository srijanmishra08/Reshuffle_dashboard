import { and, asc, desc, eq, gte, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { newId } from "@/lib/ids";
import {
  MAX_AUDIO_BYTES,
  audioTypes,
  baseMime,
  canTransition,
  clientReplySchema,
  clientStatusLabels,
  kindLabels,
  openStatuses,
  reopenableByClient,
  requestCommentSchema,
  requestCreateSchema,
  requestListQuerySchema,
  requestNumber,
  requestPatchSchema,
  requestStatusSchema,
  requestTaskSchema,
  statusLabels,
  type RequestKind,
  type RequestStatus,
} from "@/lib/schemas/client-requests";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import type { RequestDetails } from "@/server/db/schema/client-requests";
import { describeAiError, getRequestReader, keywordReader, type Reading, type RequestReader } from "@/server/lib/ai/request-reader";
import { getTranscriber, type Transcriber } from "@/server/lib/ai/transcribe";
import type { MailProvider } from "@/server/lib/mail/provider";
import { fail, ok } from "@/server/lib/result";
import { supabaseStorage, type Storage } from "@/server/lib/storage";
import { logActivity } from "@/server/services/activity";
import type { ServiceContext } from "@/server/services/companies";
import { sendRequestUpdateMail } from "@/server/services/outbound-mail";
import { createTask } from "@/server/services/project-tasks";
import { isStaffMember } from "@/server/services/staff";
import type { AuthedUser } from "@/server/session-user";

/**
 * Client requests: text and voice notes a client sends from the portal, read by AI, worked on by the team and
 * answered back to the client. See docs/CLIENT_REQUESTS.md.
 */
const { clientRequests, clientRequestUpdates, companies, deliveryProjects, projectTasks, legacyFreelancers, user } = schema;

export const AUDIO_BUCKET = "client-requests";

type Row = typeof clientRequests.$inferSelect;
type UpdateRow = typeof clientRequestUpdates.$inferSelect;

export type AiDeps = { reader?: RequestReader | null; transcriber?: Transcriber | null; storage?: Storage };
type MailOptions = { mailProvider?: MailProvider | null };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const readOnlyRefusal = (u: AuthedUser) => (u.previewReadOnly ? fail("FORBIDDEN", "This is a read-only preview of a real account. Nothing can be changed.") : null);
const NO_CLIENT = "No client record is linked to this sign-in. Ask the team to link it.";

/* --------------------------------- views ---------------------------------- */

function clientUpdateView(u: UpdateRow) {
  return {
    id: u.id,
    authorRole: u.authorRole,
    authorName: u.authorRole === "CLIENT" ? u.authorName : u.authorName || "Reshuffle team",
    kind: u.kind,
    body: u.body,
    toStatus: u.toStatus,
    toStatusLabel: u.toStatus ? clientStatusLabels[u.toStatus as RequestStatus] ?? u.toStatus : null,
    createdAt: u.createdAt,
  };
}

function clientView(r: Row, projectName: string | null = null) {
  const status = r.status as RequestStatus;
  return {
    id: r.id,
    number: requestNumber(r.number),
    channel: r.channel,
    text: r.clientText,
    transcript: r.transcript,
    hasAudio: Boolean(r.audioKey),
    audioSeconds: r.audioSeconds,
    projectId: r.projectId,
    projectName,
    kind: r.kind,
    kindLabel: kindLabels[r.kind as RequestKind] ?? r.kind,
    title: r.aiStatus === "PENDING" ? "" : r.title,
    clientAck: r.clientAck,
    status,
    statusLabel: clientStatusLabels[status] ?? r.status,
    open: openStatuses.includes(status),
    resolutionNote: r.resolutionNote,
    resolvedAt: r.resolvedAt,
    createdAt: r.createdAt,
    unread: Boolean(r.clientUpdatedAt && (!r.clientSeenAt || r.clientUpdatedAt > r.clientSeenAt)),
  };
}
export type ClientRequestView = ReturnType<typeof clientView>;

function teamUpdateView(u: UpdateRow) {
  return {
    id: u.id,
    authorRole: u.authorRole,
    authorName: u.authorName,
    kind: u.kind,
    body: u.body,
    fromStatus: u.fromStatus,
    toStatus: u.toStatus,
    internal: u.internal,
    createdAt: u.createdAt,
  };
}

const teamColumns = {
  row: clientRequests,
  companyName: companies.name,
  projectName: deliveryProjects.name,
  assigneeName: user.name,
  freelancerName: legacyFreelancers.freelancer,
};

type TeamJoined = { row: Row; companyName: string | null; projectName: string | null; assigneeName: string | null; freelancerName: string | null };

function teamView(j: TeamJoined) {
  const r = j.row;
  return {
    id: r.id,
    number: requestNumber(r.number),
    companyId: r.companyId,
    companyName: j.companyName ?? "",
    projectId: r.projectId,
    projectName: j.projectName,
    submittedByName: r.submittedByName,
    submittedByEmail: r.submittedByEmail,
    channel: r.channel,
    clientText: r.clientText,
    hasAudio: Boolean(r.audioKey),
    audioSeconds: r.audioSeconds,
    transcript: r.transcript,
    language: r.language,
    kind: r.kind,
    priority: r.priority,
    title: r.title,
    summary: r.summary,
    details: r.details,
    clientAck: r.clientAck,
    aiStatus: r.aiStatus,
    aiModel: r.aiModel,
    aiError: r.aiError,
    aiAt: r.aiAt,
    editedByTeam: r.editedByTeam,
    status: r.status,
    statusLabel: statusLabels[r.status as RequestStatus] ?? r.status,
    assigneeUserId: r.assigneeUserId,
    assigneeName: j.assigneeName,
    assigneeFreelancerId: r.assigneeFreelancerId,
    freelancerName: j.freelancerName,
    taskId: r.taskId,
    resolutionNote: r.resolutionNote,
    resolvedAt: r.resolvedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
export type TeamRequestView = ReturnType<typeof teamView>;

function teamQuery(db: Db) {
  return db
    .select(teamColumns)
    .from(clientRequests)
    .leftJoin(companies, eq(companies.id, clientRequests.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .leftJoin(user, eq(user.id, clientRequests.assigneeUserId))
    .leftJoin(legacyFreelancers, eq(legacyFreelancers.id, clientRequests.assigneeFreelancerId));
}

async function loadInOrg(db: Db, orgId: string, id: string): Promise<Row | null> {
  const rows = await db.select().from(clientRequests).where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, orgId))).limit(1);
  return rows[0] ?? null;
}

async function loadTeamView(db: Db, orgId: string, id: string) {
  const rows = await teamQuery(db).where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, orgId))).limit(1);
  return rows[0] ? teamView(rows[0]) : null;
}

async function insertUpdate(db: Db, values: Omit<typeof clientRequestUpdates.$inferInsert, "id" | "createdAt">) {
  const [row] = await db.insert(clientRequestUpdates).values(values).returning();
  return row;
}

async function projectOfCompany(db: Db, orgId: string, companyId: string, projectId: string) {
  const rows = await db
    .select({ id: deliveryProjects.id, name: deliveryProjects.name })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.id, projectId), eq(deliveryProjects.companyId, companyId), eq(deliveryProjects.orgId, orgId)))
    .limit(1);
  return rows[0] ?? null;
}

/* ------------------------------ client side ------------------------------ */

export type AudioUpload = { bytes: Buffer; mime: string };

/** A client sends a text and/or a voice note. The AI reading happens afterwards (`analyseRequest`). */
export async function createClientRequest(db: Db, u: AuthedUser, raw: unknown, audio: AudioUpload | null, storage: Storage = supabaseStorage) {
  const refusal = readOnlyRefusal(u);
  if (refusal) return refusal;
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const parsed = requestCreateSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid request", parsed.error.flatten());
  const input = parsed.data;
  if (!input.text && !audio) return fail("VALIDATION", "Type a message or record a voice note");

  let ext: string | null = null;
  if (audio) {
    if (audio.bytes.length === 0) return fail("VALIDATION", "The voice note is empty. Record it again.");
    if (audio.bytes.length > MAX_AUDIO_BYTES) return fail("VALIDATION", "The voice note is too long. Keep it under 5 minutes.");
    ext = audioTypes[baseMime(audio.mime)] ?? null;
    if (!ext) return fail("VALIDATION", "This audio format is not supported");
  }

  const company = (await db.select({ id: companies.id }).from(companies).where(and(eq(companies.id, companyId), eq(companies.orgId, u.orgId))).limit(1))[0];
  if (!company) return fail("NOT_FOUND", NO_CLIENT);
  let projectName: string | null = null;
  if (input.projectId) {
    const project = await projectOfCompany(db, u.orgId, companyId, input.projectId);
    if (!project) return fail("NOT_FOUND", "Project not found");
    projectName = project.name;
  }

  const id = newId();
  const audioKey = audio && ext ? `${u.orgId}/${id}.${ext}` : null;
  if (audio && audioKey) {
    try {
      await storage.put(AUDIO_BUCKET, audioKey, audio.bytes, baseMime(audio.mime));
    } catch {
      return fail("CONFLICT", "The voice note could not be saved. Try again, or type the message.");
    }
  }

  const fallbackTitle = input.text ? clip(input.text.split("\n")[0], 80) : `Voice note from ${u.name || "the client"}`;
  const row = await db.transaction(async (tx) => {
    // One numbering series per organisation; the lock keeps two sends at the same moment from taking the same number.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`client_requests:${u.orgId}`}))`);
    const [{ max }] = await tx.select({ max: sql<number | null>`max(${clientRequests.number})` }).from(clientRequests).where(eq(clientRequests.orgId, u.orgId));
    const [inserted] = await tx
      .insert(clientRequests)
      .values({
        id,
        orgId: u.orgId,
        number: Number(max ?? 0) + 1,
        companyId,
        projectId: input.projectId ?? null,
        submittedByUserId: u.id,
        submittedByName: (u.name || u.email).slice(0, 200),
        submittedByEmail: u.email,
        channel: audio ? "VOICE" : "TEXT",
        clientText: input.text,
        audioKey,
        audioMime: audio ? baseMime(audio.mime) : null,
        audioBytes: audio ? audio.bytes.length : null,
        audioSeconds: audio ? (input.audioSeconds ?? null) : null,
        title: fallbackTitle,
        summary: input.text,
      })
      .returning();
    return inserted;
  });

  await logActivity({ actorId: u.id, action: "client_request.created", module: "requests", entityType: "client_request", entityId: row.id, metadata: { channel: row.channel } }, db);
  return ok(clientView(row, projectName));
}

export async function listClientRequests(db: Db, u: AuthedUser) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const rows = await db
    .select({ row: clientRequests, projectName: deliveryProjects.name })
    .from(clientRequests)
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, clientRequests.projectId))
    .where(and(eq(clientRequests.companyId, companyId), eq(clientRequests.orgId, u.orgId)))
    .orderBy(desc(clientRequests.createdAt))
    .limit(100);
  return ok(rows.map((r) => clientView(r.row, r.projectName)));
}

async function clientRow(db: Db, u: AuthedUser, id: string) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return null;
  const rows = await db
    .select()
    .from(clientRequests)
    .where(and(eq(clientRequests.id, id), eq(clientRequests.companyId, companyId), eq(clientRequests.orgId, u.orgId)))
    .limit(1);
  return rows[0] ?? null;
}

/** One request with the updates the client may see. Opening it marks the team's updates as read. */
export async function getClientRequest(db: Db, u: AuthedUser, id: string, now = new Date()) {
  const row = await clientRow(db, u, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  const updates = await db
    .select()
    .from(clientRequestUpdates)
    .where(and(eq(clientRequestUpdates.requestId, id), eq(clientRequestUpdates.internal, false)))
    .orderBy(asc(clientRequestUpdates.createdAt));
  const projectName = row.projectId ? ((await db.select({ name: deliveryProjects.name }).from(deliveryProjects).where(eq(deliveryProjects.id, row.projectId)).limit(1))[0]?.name ?? null) : null;
  const view = clientView(row, projectName);
  if (!u.previewing && view.unread) await db.update(clientRequests).set({ clientSeenAt: now }).where(eq(clientRequests.id, id));
  return ok({ ...view, updates: updates.map(clientUpdateView) });
}

/** The client writes back. A reply to a resolved or declined request sends it back to the team. */
export async function clientReply(db: Db, u: AuthedUser, id: string, raw: unknown) {
  const refusal = readOnlyRefusal(u);
  if (refusal) return refusal;
  const parsed = clientReplySchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid reply");
  const row = await clientRow(db, u, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (row.status === "CLOSED") return fail("CONFLICT", "This request is closed. Send a new one from the portal.");

  const now = new Date();
  const reopen = reopenableByClient.includes(row.status as RequestStatus);
  await insertUpdate(db, { orgId: row.orgId, requestId: id, authorRole: "CLIENT", authorName: (u.name || u.email).slice(0, 200), authorUserId: u.id, kind: "COMMENT", body: parsed.data.body });
  if (reopen) {
    await insertUpdate(db, { orgId: row.orgId, requestId: id, authorRole: "SYSTEM", authorName: "", kind: "REOPENED", body: "Reopened by the client's reply", fromStatus: row.status, toStatus: "ACKNOWLEDGED" });
  }
  await db
    .update(clientRequests)
    .set({ updatedAt: now, ...(reopen ? { status: "ACKNOWLEDGED", resolvedAt: null, resolvedBy: null } : {}) })
    .where(eq(clientRequests.id, id));
  await logActivity({ actorId: u.id, action: reopen ? "client_request.reopened" : "client_request.client_replied", module: "requests", entityType: "client_request", entityId: id }, db);
  return getClientRequest(db, u, id, now);
}

/* ------------------------------- AI reading ------------------------------- */

function detailsFrom(reading: Reading): RequestDetails {
  return {
    whereInApp: reading.whereInApp,
    whatHappens: reading.whatHappens,
    expected: reading.expected,
    steps: reading.steps,
    clarifyingQuestion: reading.clarifyingQuestion,
    confidence: reading.confidence,
  };
}

export type AnalyseResult = { aiStatus: "DONE" | "FALLBACK" | "FAILED"; model: string | null };

/**
 * Transcribes a voice note (if not done yet) and reads the message with the AI, falling back to the keyword reader when there
 * is no key, the model declines, or the call fails. A reading the team already corrected keeps the team's kind, priority, title
 * and summary. Safe to run again.
 */
export async function analyseRequest(db: Db, orgId: string, id: string, deps: AiDeps = {}) {
  const reader = deps.reader === undefined ? getRequestReader() : deps.reader;
  const transcriber = deps.transcriber === undefined ? getTranscriber() : deps.transcriber;
  const storage = deps.storage ?? supabaseStorage;

  const row = await loadInOrg(db, orgId, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  const company = (await db.select({ name: companies.name }).from(companies).where(eq(companies.id, row.companyId)).limit(1))[0];
  const projectName = row.projectId ? ((await db.select({ name: deliveryProjects.name }).from(deliveryProjects).where(eq(deliveryProjects.id, row.projectId)).limit(1))[0]?.name ?? null) : null;

  let transcript = row.transcript;
  const errors: string[] = [];
  if (row.audioKey && !transcript) {
    if (!transcriber) {
      errors.push("Voice note not transcribed: speech to text is not set up (TRANSCRIBE_API_KEY)");
    } else {
      try {
        const bytes = await storage.get(AUDIO_BUCKET, row.audioKey);
        if (!bytes) throw new Error("The voice note file is missing from storage");
        const result = await transcriber.transcribe({ bytes, mime: row.audioMime ?? "audio/webm", filename: row.audioKey.split("/").pop() ?? "note.webm" });
        transcript = result.text || null;
        if (!transcript) errors.push("The voice note came back empty from speech to text");
      } catch (error) {
        errors.push(describeAiError(error));
      }
    }
  }

  const text = [row.clientText, transcript].filter((t): t is string => Boolean(t && t.trim())).join("\n\n");
  const now = new Date();
  if (!text) {
    await db
      .update(clientRequests)
      .set({ transcript, aiStatus: "FAILED", aiError: clip(errors.join("; ") || "Nothing to read", 500), aiAt: now, updatedAt: now })
      .where(eq(clientRequests.id, id));
    return ok<AnalyseResult>({ aiStatus: "FAILED", model: null });
  }

  const input = { text, companyName: company?.name ?? "", projectName };
  let reading: Reading;
  let model: string;
  let aiStatus: "DONE" | "FALLBACK";
  if (reader) {
    try {
      reading = await reader.read(input);
      model = reader.name;
      aiStatus = "DONE";
    } catch (error) {
      errors.push(describeAiError(error));
      reading = await keywordReader.read(input);
      model = keywordReader.name;
      aiStatus = "FALLBACK";
    }
  } else {
    reading = await keywordReader.read(input);
    model = keywordReader.name;
    aiStatus = "FALLBACK";
  }

  const fresh = await loadInOrg(db, orgId, id); // the team may have edited it while the model was reading
  const keepTeam = fresh?.editedByTeam ?? row.editedByTeam;
  await db
    .update(clientRequests)
    .set({
      transcript,
      language: reading.language,
      details: detailsFrom(reading),
      clientAck: reading.clientAck,
      aiStatus,
      aiModel: model,
      aiError: errors.length > 0 ? clip(errors.join("; "), 500) : null,
      aiAt: now,
      updatedAt: now,
      ...(keepTeam ? {} : { kind: reading.kind, priority: reading.priority, title: reading.title, summary: reading.summary }),
    })
    .where(eq(clientRequests.id, id));
  await insertUpdate(db, {
    orgId,
    requestId: id,
    authorRole: "SYSTEM",
    authorName: "",
    kind: "AI",
    internal: true,
    body: `${aiStatus === "DONE" ? `Read by ${model}` : "Read by keywords, please check"}: ${kindLabels[reading.kind]}, ${reading.priority.toLowerCase()} priority${keepTeam ? " (team's edits kept)" : ""}.`,
  });
  return ok<AnalyseResult>({ aiStatus, model });
}

/** For the daily cron: requests whose reading is still pending or failed, older than a few minutes, from the last week. */
export async function retryStaleAnalyses(db: Db, deps: AiDeps = {}, now = new Date()) {
  const rows = await db
    .select({ id: clientRequests.id, orgId: clientRequests.orgId })
    .from(clientRequests)
    .where(
      and(
        inArray(clientRequests.aiStatus, ["PENDING", "FAILED"]),
        lt(clientRequests.createdAt, new Date(now.getTime() - 10 * 60 * 1000)),
        gte(clientRequests.createdAt, new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000))
      )
    )
    .orderBy(asc(clientRequests.createdAt))
    .limit(5); // each can take a model call; keep the cron inside its time limit
  let done = 0;
  for (const r of rows) {
    const result = await analyseRequest(db, r.orgId, r.id, deps);
    if (result.ok && result.data.aiStatus !== "FAILED") done += 1;
  }
  return { tried: rows.length, done };
}

/* -------------------------------- team side ------------------------------- */

export async function listRequestsForTeam(db: Db, ctx: ServiceContext, rawQuery: unknown) {
  const parsed = requestListQuerySchema.safeParse(rawQuery ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid filter");
  const q = parsed.data;
  const filters: (SQL | undefined)[] = [eq(clientRequests.orgId, ctx.orgId)];
  if (q.status === "OPEN") filters.push(inArray(clientRequests.status, [...openStatuses]));
  else if (q.status !== "ALL") filters.push(eq(clientRequests.status, q.status));
  if (q.kind) filters.push(eq(clientRequests.kind, q.kind));
  if (q.companyId) filters.push(eq(clientRequests.companyId, q.companyId));
  if (q.q) {
    const num = /^req-?(\d+)$/i.exec(q.q) ?? /^(\d+)$/.exec(q.q);
    const like = `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    filters.push(
      or(
        num ? eq(clientRequests.number, Number(num[1])) : undefined,
        ilike(clientRequests.title, like),
        ilike(clientRequests.clientText, like),
        ilike(clientRequests.transcript, like),
        ilike(companies.name, like)
      )
    );
  }
  const rows = await teamQuery(db)
    .where(and(...filters))
    .orderBy(desc(clientRequests.createdAt))
    .limit(300);
  return ok(rows.map(teamView));
}

/** Number of requests nobody has looked at yet, for the bell. */
export async function countNewRequests(db: Db, orgId: string) {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(clientRequests)
    .where(and(eq(clientRequests.orgId, orgId), eq(clientRequests.status, "NEW")));
  return Number(n);
}

export async function getRequestForTeam(db: Db, ctx: ServiceContext, id: string) {
  const view = await loadTeamView(db, ctx.orgId, id);
  if (!view) return fail("NOT_FOUND", "Request not found");
  const [updates, projects, task] = await Promise.all([
    db.select().from(clientRequestUpdates).where(eq(clientRequestUpdates.requestId, id)).orderBy(asc(clientRequestUpdates.createdAt)),
    db
      .select({ id: deliveryProjects.id, name: deliveryProjects.name, status: deliveryProjects.status })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.companyId, view.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .orderBy(desc(deliveryProjects.createdAt)),
    view.taskId
      ? db.select({ id: projectTasks.id, title: projectTasks.title, status: projectTasks.status, projectId: projectTasks.projectId }).from(projectTasks).where(eq(projectTasks.id, view.taskId)).limit(1)
      : Promise.resolve([]),
  ]);
  return ok({ ...view, updates: updates.map(teamUpdateView), projects, task: task[0] ?? null });
}

/** The team corrects the AI's reading, moves the request to a project or assigns it. */
export async function updateRequest(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = requestPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid change", parsed.error.flatten());
  const input = parsed.data;
  const row = await loadInOrg(db, ctx.orgId, id);
  if (!row) return fail("NOT_FOUND", "Request not found");

  if (input.projectId && !(await projectOfCompany(db, ctx.orgId, row.companyId, input.projectId))) return fail("NOT_FOUND", "That project is not one of this client's");
  if (input.assigneeUserId && !(await isStaffMember(db, ctx.orgId, input.assigneeUserId))) return fail("NOT_FOUND", "Team member not found");
  let freelancerName: string | null = null;
  if (input.assigneeFreelancerId) {
    const f = await db.select({ name: legacyFreelancers.freelancer }).from(legacyFreelancers).where(eq(legacyFreelancers.id, input.assigneeFreelancerId)).limit(1);
    if (f.length === 0) return fail("NOT_FOUND", "Freelancer not found");
    freelancerName = f[0].name;
  }

  const reading = ["kind", "priority", "title", "summary"].some((k) => k in input);
  const now = new Date();
  await db
    .update(clientRequests)
    .set({ ...input, ...(reading ? { editedByTeam: true } : {}), updatedAt: now })
    .where(eq(clientRequests.id, id));

  const assigneeChanged =
    ("assigneeUserId" in input && input.assigneeUserId !== row.assigneeUserId) || ("assigneeFreelancerId" in input && input.assigneeFreelancerId !== row.assigneeFreelancerId);
  if (assigneeChanged) {
    const userName = input.assigneeUserId ? ((await db.select({ name: user.name }).from(user).where(eq(user.id, input.assigneeUserId)).limit(1))[0]?.name ?? "") : null;
    const who = [userName, freelancerName].filter(Boolean).join(" and ");
    await insertUpdate(db, { orgId: ctx.orgId, requestId: id, authorRole: "TEAM", authorName: actorName, authorUserId: ctx.userId, kind: "ASSIGNED", internal: true, body: who ? `Assigned to ${who}` : "Unassigned" });
  }
  await logActivity({ actorId: ctx.userId, action: "client_request.updated", module: "requests", entityType: "client_request", entityId: id, metadata: { fields: Object.keys(input) } }, db);
  return getRequestForTeam(db, ctx, id);
}

/** Emails the client about a visible update. Best effort: no Gmail, or no address, simply means no email. */
async function notifyClient(db: Db, ctx: ServiceContext, row: Row, updateId: string, note: string, status: string, options: MailOptions) {
  if (!row.submittedByEmail) return;
  try {
    await sendRequestUpdateMail(
      db,
      ctx,
      {
        to: row.submittedByEmail,
        requestId: row.id,
        updateId,
        companyId: row.companyId,
        number: requestNumber(row.number),
        title: row.title || "Your request",
        status: clientStatusLabels[status as RequestStatus] ?? status,
        note,
      },
      { provider: options.mailProvider }
    );
  } catch {
    // The portal shows the update either way.
  }
}

/** Moves a request along. Resolving or declining needs a note for the client, who is emailed. */
export async function changeRequestStatus(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, options: MailOptions = {}) {
  const parsed = requestStatusSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid status", parsed.error.flatten());
  const { status, note } = parsed.data;
  const row = await loadInOrg(db, ctx.orgId, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (row.status === status) return fail("CONFLICT", `It is already ${statusLabels[status].toLowerCase()}`);
  if (!canTransition(row.status, status)) return fail("CONFLICT", `A request that is ${statusLabels[row.status as RequestStatus]?.toLowerCase() ?? row.status} cannot move to ${statusLabels[status].toLowerCase()}`);

  const now = new Date();
  await db
    .update(clientRequests)
    .set({
      status,
      updatedAt: now,
      clientUpdatedAt: now,
      ...(status === "RESOLVED" || status === "WONT_DO" ? { resolutionNote: note ?? null, resolvedAt: now, resolvedBy: ctx.userId } : {}),
      ...(status === "ACKNOWLEDGED" || status === "IN_PROGRESS" ? { resolvedAt: null, resolvedBy: null } : {}),
    })
    .where(eq(clientRequests.id, id));
  const update = await insertUpdate(db, {
    orgId: ctx.orgId,
    requestId: id,
    authorRole: "TEAM",
    authorName: actorName,
    authorUserId: ctx.userId,
    kind: "STATUS",
    body: note ?? "",
    fromStatus: row.status,
    toStatus: status,
  });
  await logActivity({ actorId: ctx.userId, action: "client_request.status", module: "requests", entityType: "client_request", entityId: id, metadata: { from: row.status, to: status } }, db);
  if (status === "RESOLVED" || status === "WONT_DO") await notifyClient(db, ctx, row, update.id, note ?? "", status, options);
  return getRequestForTeam(db, ctx, id);
}

/** A note on the request. Internal notes stay with the team; the rest goes to the client (and by email). */
export async function addRequestComment(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, options: MailOptions = {}) {
  const parsed = requestCommentSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid note");
  const row = await loadInOrg(db, ctx.orgId, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  const now = new Date();
  const update = await insertUpdate(db, {
    orgId: ctx.orgId,
    requestId: id,
    authorRole: "TEAM",
    authorName: actorName,
    authorUserId: ctx.userId,
    kind: "COMMENT",
    body: parsed.data.body,
    internal: parsed.data.internal,
  });
  await db
    .update(clientRequests)
    .set({ updatedAt: now, ...(parsed.data.internal ? {} : { clientUpdatedAt: now }) })
    .where(eq(clientRequests.id, id));
  await logActivity({ actorId: ctx.userId, action: "client_request.commented", module: "requests", entityType: "client_request", entityId: id, metadata: { internal: parsed.data.internal } }, db);
  if (!parsed.data.internal) await notifyClient(db, ctx, row, update.id, parsed.data.body, row.status, options);
  return getRequestForTeam(db, ctx, id);
}

const taskPriority = { URGENT: "HIGH", HIGH: "HIGH", NORMAL: "MEDIUM", LOW: "LOW" } as const;

/** Puts the request on a project's task board, so the developer sees it with their other work. Starts the request. */
export async function createTaskFromRequest(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = requestTaskSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid task");
  const row = await loadInOrg(db, ctx.orgId, id);
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (row.taskId) return fail("CONFLICT", "This request already has a task");
  const projectId = parsed.data.projectId ?? row.projectId;
  if (!projectId) return fail("VALIDATION", "Choose the project the task goes on");
  const project = await projectOfCompany(db, ctx.orgId, row.companyId, projectId);
  if (!project) return fail("NOT_FOUND", "That project is not one of this client's");
  const freelancerId = parsed.data.assigneeFreelancerId === undefined ? row.assigneeFreelancerId : parsed.data.assigneeFreelancerId;

  const details = row.details ?? {};
  const description = [
    `${kindLabels[row.kind as RequestKind] ?? row.kind} from the client (${requestNumber(row.number)}).`,
    row.summary,
    details.whereInApp ? `Where: ${details.whereInApp}` : null,
    details.whatHappens ? `What happens: ${details.whatHappens}` : null,
    details.expected ? `Expected: ${details.expected}` : null,
    details.steps && details.steps.length > 0 ? `Steps:\n${details.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : null,
    `Client's words: ${[row.clientText, row.transcript].filter(Boolean).join(" / ")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const created = await createTask(db, ctx, projectId, {
    title: clip(`${requestNumber(row.number)}: ${row.title || "Client request"}`, 200),
    description: clip(description, 4000),
    status: "TODO",
    priority: taskPriority[row.priority as keyof typeof taskPriority] ?? "MEDIUM",
    dueDate: parsed.data.dueDate ?? null,
    assigneeId: freelancerId ?? null,
  });
  if (!created.ok) return created;

  const now = new Date();
  const starts = row.status === "NEW" || row.status === "ACKNOWLEDGED";
  await db
    .update(clientRequests)
    .set({ taskId: created.data.id, projectId, assigneeFreelancerId: freelancerId ?? null, updatedAt: now, ...(starts ? { status: "IN_PROGRESS", clientUpdatedAt: now } : {}) })
    .where(eq(clientRequests.id, id));
  await insertUpdate(db, { orgId: ctx.orgId, requestId: id, authorRole: "TEAM", authorName: actorName, authorUserId: ctx.userId, kind: "TASK", internal: true, body: `Task added to ${project.name}` });
  if (starts) {
    await insertUpdate(db, { orgId: ctx.orgId, requestId: id, authorRole: "TEAM", authorName: actorName, authorUserId: ctx.userId, kind: "STATUS", body: "", fromStatus: row.status, toStatus: "IN_PROGRESS" });
  }
  await logActivity({ actorId: ctx.userId, action: "client_request.task_created", module: "requests", entityType: "client_request", entityId: id, metadata: { taskId: created.data.id } }, db);
  return getRequestForTeam(db, ctx, id);
}

/* --------------------------------- audio --------------------------------- */

/** The voice note's bytes. `companyId` limits it to one client's requests (the portal); the team passes none. */
export async function getRequestAudio(db: Db, scope: { orgId: string; companyId?: string | null }, id: string, storage: Storage = supabaseStorage) {
  if (scope.companyId === null) return fail("NOT_FOUND", "Request not found");
  const rows = await db
    .select({ audioKey: clientRequests.audioKey, audioMime: clientRequests.audioMime })
    .from(clientRequests)
    .where(and(eq(clientRequests.id, id), eq(clientRequests.orgId, scope.orgId), scope.companyId ? eq(clientRequests.companyId, scope.companyId) : undefined))
    .limit(1);
  const row = rows[0];
  if (!row) return fail("NOT_FOUND", "Request not found");
  if (!row.audioKey) return fail("NOT_FOUND", "This request has no voice note");
  const bytes = await storage.get(AUDIO_BUCKET, row.audioKey);
  if (!bytes) return fail("NOT_FOUND", "The voice note file is missing");
  return ok({ bytes, mime: row.audioMime ?? "audio/webm" });
}
