import { and, asc, desc, eq, ilike, inArray, max, or, sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import {
  audioMimeValues,
  clientReplySchema,
  clientTicketSchema,
  MAX_AUDIO_BYTES,
  openTicketStatuses,
  ticketKindLabels,
  ticketPatchSchema,
  ticketQuerySchema,
  ticketResolveSchema,
  ticketUpdateSchema,
} from "@/lib/schemas/support";
import type { Db } from "@/server/db/client";
import { schema } from "@/server/db/client";
import { triageMessage, type Triage, type TriageProvider } from "@/server/lib/ai/ticket-triage";
import { ticketAssigned, ticketResolved } from "@/server/lib/mail/templates";
import type { MailProvider } from "@/server/lib/mail/provider";
import { fail, ok } from "@/server/lib/result";
import { supabaseStorage, type Storage } from "@/server/lib/storage";
import { logActivity } from "@/server/services/activity";
import type { ServiceContext } from "@/server/services/companies";
import { sendTicketMail } from "@/server/services/outbound-mail";
import { createTask } from "@/server/services/project-tasks";
import { isStaffMember } from "@/server/services/staff";
import type { AuthedUser } from "@/server/session-user";

/**
 * Client requests: a client types or records what they need in the portal, the AI triage turns it into
 * a ticket (bug, change, new feature, maintenance or question, with an English summary), the team picks
 * it up on /support, works it (optionally as a task on the project board), resolves it with a note, and
 * the client sees that note in the portal and by email.
 */

const { supportTickets, ticketUpdates, companies, deliveryProjects, user } = schema;

export const VOICE_BUCKET = "client-voice-notes";

type Deps = {
  storage?: Storage;
  /** `undefined` uses the configured model (or the keyword rules without a key); `null` forces the rules. */
  triage?: TriageProvider | null;
  /** `undefined` uses the connected Gmail; `null` means do not email. */
  mail?: MailProvider | null;
};

type Ticket = typeof supportTickets.$inferSelect;
type Update = typeof ticketUpdates.$inferSelect;

const isOpen = (status: string) => (openTicketStatuses as readonly string[]).includes(status);

const extFor = (mime: string) =>
  mime.includes("webm") ? "webm" : mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : mime.includes("wav") ? "wav" : mime.includes("aac") ? "aac" : "m4a";

/** The parts of a ticket a client may see. No assignee, internal notes or triage details. */
function clientView(t: Ticket, updates: Update[], projectName: string | null) {
  return {
    id: t.id,
    number: t.number,
    channel: t.channel,
    message: t.message,
    hasAudio: Boolean(t.audioPath),
    kind: t.kind,
    title: t.title,
    summary: t.summary,
    status: t.status,
    projectId: t.projectId,
    projectName,
    resolution: t.resolution,
    resolvedAt: t.resolvedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    updates: updates
      .filter((u) => !u.internal)
      .map((u) => ({ id: u.id, authorRole: u.authorRole, authorName: u.authorName, body: u.body, statusTo: u.statusTo, createdAt: u.createdAt })),
  };
}
export type ClientTicketView = ReturnType<typeof clientView>;

async function updatesFor(db: Db, ticketIds: string[]) {
  const grouped = new Map<string, Update[]>();
  if (ticketIds.length === 0) return grouped;
  const rows = await db.select().from(ticketUpdates).where(inArray(ticketUpdates.ticketId, ticketIds)).orderBy(asc(ticketUpdates.createdAt));
  for (const row of rows) grouped.set(row.ticketId, [...(grouped.get(row.ticketId) ?? []), row]);
  return grouped;
}

async function addUpdate(
  db: Db,
  input: { orgId: string; ticketId: string; authorRole: "TEAM" | "CLIENT" | "SYSTEM"; authorName: string; authorUserId?: string | null; body?: string; internal?: boolean; statusFrom?: string | null; statusTo?: string | null }
) {
  const [row] = await db
    .insert(ticketUpdates)
    .values({
      orgId: input.orgId,
      ticketId: input.ticketId,
      authorRole: input.authorRole,
      authorName: input.authorName.slice(0, 200),
      authorUserId: input.authorUserId ?? null,
      body: input.body ?? "",
      internal: input.internal ?? false,
      statusFrom: input.statusFrom ?? null,
      statusTo: input.statusTo ?? null,
    })
    .returning();
  return row;
}

const NO_CLIENT = "No client record is linked to this sign-in. Ask the team to link it.";
const READ_ONLY = "This is a read-only preview of a real account. Nothing can be changed.";

/* --------------------------------- client ---------------------------------- */

export type VoiceNote = { bytes: Buffer; mime: string };

/**
 * A client sends a request from the text bar or the voice bar. A voice note is saved privately; its
 * transcript (from the browser, editable by the client) is what the AI reads. A voice note with no
 * transcript is still accepted and marked PENDING for the team to listen to.
 */
export async function createClientTicket(db: Db, u: AuthedUser, raw: unknown, voice: VoiceNote | null, deps: Deps = {}) {
  if (u.previewReadOnly) return fail("FORBIDDEN", READ_ONLY);
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const parsed = clientTicketSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid request", parsed.error.flatten());
  const input = parsed.data;

  if (!input.message && !voice) return fail("VALIDATION", "Type a message or record a voice note");
  const audioMime = voice ? voice.mime.split(";")[0].trim().toLowerCase() : null;
  if (voice) {
    if (!(audioMimeValues as readonly string[]).includes(audioMime ?? "")) return fail("VALIDATION", "This audio format is not supported");
    if (voice.bytes.length === 0) return fail("VALIDATION", "The voice note is empty");
    if (voice.bytes.length > MAX_AUDIO_BYTES) return fail("VALIDATION", "Voice notes can be up to 10 MB (about 5 minutes)");
  }

  const company = (
    await db.select({ id: companies.id, name: companies.name }).from(companies).where(and(eq(companies.id, companyId), eq(companies.orgId, u.orgId))).limit(1)
  )[0];
  if (!company) return fail("NOT_FOUND", NO_CLIENT);

  let projectName: string | null = null;
  if (input.projectId) {
    const p = (
      await db
        .select({ name: deliveryProjects.name })
        .from(deliveryProjects)
        .where(and(eq(deliveryProjects.id, input.projectId), eq(deliveryProjects.companyId, companyId), eq(deliveryProjects.orgId, u.orgId)))
        .limit(1)
    )[0];
    if (!p) return fail("NOT_FOUND", "Project not found");
    projectName = p.name;
  }

  const id = newId();
  let audioPath: string | null = null;
  if (voice && audioMime) {
    const storage = deps.storage ?? supabaseStorage;
    audioPath = `${u.orgId}/${id}.${extFor(audioMime)}`;
    try {
      await storage.put(VOICE_BUCKET, audioPath, voice.bytes, audioMime);
    } catch {
      // The bucket is made on first use; one retry after creating it.
      try {
        await storage.ensureBucket?.(VOICE_BUCKET);
        await storage.put(VOICE_BUCKET, audioPath, voice.bytes, audioMime);
      } catch {
        return fail("CONFLICT", "The voice note could not be saved. Please try again.");
      }
    }
  }

  const triage: Triage | null = input.message
    ? await triageMessage({ message: input.message, clientName: company.name, projectName }, deps.triage)
    : null;

  const ticket = await db.transaction(async (tx) => {
    const top = await tx.select({ top: max(supportTickets.number) }).from(supportTickets).where(eq(supportTickets.orgId, u.orgId));
    const number = (top[0]?.top ?? 0) + 1;
    const [row] = await tx
      .insert(supportTickets)
      .values({
        id,
        orgId: u.orgId,
        number,
        companyId,
        projectId: input.projectId ?? null,
        channel: voice ? "VOICE" : "TEXT",
        message: input.message,
        audioPath,
        audioMime,
        audioSeconds: input.audioSeconds ?? null,
        language: triage?.language ?? "OTHER",
        kind: triage?.kind ?? "QUESTION",
        priority: triage?.priority ?? "NORMAL",
        title: triage?.title ?? `Voice note from ${u.name || company.name}`,
        summary: triage?.summary ?? "Voice note with no transcript. Listen to it and add a transcript to analyse it.",
        triage: triage?.source ?? "PENDING",
        triageModel: triage?.model ?? null,
        status: "NEW",
        createdByUserId: u.id,
        createdByName: u.name,
        createdByEmail: u.email,
      })
      .returning();
    await tx.insert(ticketUpdates).values({ orgId: u.orgId, ticketId: row.id, authorRole: "SYSTEM", authorName: "", body: "", statusTo: "NEW" });
    return row;
  });

  await logActivity(
    { actorId: u.id, action: "ticket.created", module: "support", entityType: "ticket", entityId: ticket.id, metadata: { kind: ticket.kind, channel: ticket.channel, triage: ticket.triage } },
    db
  );
  const updates = await updatesFor(db, [ticket.id]);
  return ok(clientView(ticket, updates.get(ticket.id) ?? [], projectName));
}

/** The client's requests, newest first, with the replies they may see, and their projects for the picker. */
export async function listClientTickets(db: Db, u: AuthedUser) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return fail("NOT_FOUND", NO_CLIENT);
  const rows = await db
    .select({ ticket: supportTickets, projectName: deliveryProjects.name })
    .from(supportTickets)
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, supportTickets.projectId))
    .where(and(eq(supportTickets.orgId, u.orgId), eq(supportTickets.companyId, companyId)))
    .orderBy(desc(supportTickets.createdAt))
    .limit(200);
  const updates = await updatesFor(db, rows.map((r) => r.ticket.id));
  const projects = await db
    .select({ id: deliveryProjects.id, name: deliveryProjects.name })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.orgId, u.orgId), eq(deliveryProjects.companyId, companyId), inArray(deliveryProjects.status, ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED"])))
    .orderBy(asc(deliveryProjects.name));
  return ok({ tickets: rows.map((r) => clientView(r.ticket, updates.get(r.ticket.id) ?? [], r.projectName)), projects });
}

async function clientTicket(db: Db, u: AuthedUser, id: string) {
  const companyId = u.links.companyId;
  if (u.role !== "CLIENT" || !companyId) return null;
  const rows = await db
    .select()
    .from(supportTickets)
    .where(and(eq(supportTickets.id, id), eq(supportTickets.orgId, u.orgId), eq(supportTickets.companyId, companyId)))
    .limit(1);
  return rows[0] ?? null;
}

/** A reply from the client. Replying to a resolved request reopens it, and one waiting on the client goes back to the team. */
export async function addClientReply(db: Db, u: AuthedUser, id: string, raw: unknown) {
  if (u.previewReadOnly) return fail("FORBIDDEN", READ_ONLY);
  const parsed = clientReplySchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid reply");
  const ticket = await clientTicket(db, u, id);
  if (!ticket) return fail("NOT_FOUND", "Request not found");
  if (ticket.status === "CLOSED") return fail("CONFLICT", "This request is closed. Send a new one.");

  const reopen = ticket.status === "RESOLVED" || ticket.status === "WAITING_CLIENT";
  const statusTo = reopen ? "IN_PROGRESS" : null;
  await addUpdate(db, {
    orgId: u.orgId,
    ticketId: id,
    authorRole: "CLIENT",
    authorName: u.name,
    authorUserId: u.id,
    body: parsed.data.body,
    statusFrom: statusTo ? ticket.status : null,
    statusTo,
  });
  await db
    .update(supportTickets)
    .set({ ...(statusTo ? { status: statusTo, resolvedAt: null } : {}), updatedAt: new Date() })
    .where(eq(supportTickets.id, id));
  await logActivity({ actorId: u.id, action: reopen ? "ticket.reopened" : "ticket.client_replied", module: "support", entityType: "ticket", entityId: id }, db);
  return ok({ id, status: statusTo ?? ticket.status });
}

export async function getClientTicketAudio(db: Db, u: AuthedUser, id: string, storage: Storage = supabaseStorage) {
  const ticket = await clientTicket(db, u, id);
  if (!ticket?.audioPath) return fail("NOT_FOUND", "No voice note on this request");
  const bytes = await storage.get(VOICE_BUCKET, ticket.audioPath);
  if (!bytes) return fail("NOT_FOUND", "The voice note file is missing");
  return ok({ bytes, mime: ticket.audioMime ?? "audio/webm" });
}

/* ---------------------------------- team ----------------------------------- */

const listColumns = {
  id: supportTickets.id,
  number: supportTickets.number,
  companyId: supportTickets.companyId,
  companyName: companies.name,
  projectId: supportTickets.projectId,
  projectName: deliveryProjects.name,
  channel: supportTickets.channel,
  language: supportTickets.language,
  kind: supportTickets.kind,
  priority: supportTickets.priority,
  title: supportTickets.title,
  status: supportTickets.status,
  triage: supportTickets.triage,
  assigneeId: supportTickets.assigneeId,
  assigneeName: user.name,
  taskId: supportTickets.taskId,
  createdByName: supportTickets.createdByName,
  createdAt: supportTickets.createdAt,
  updatedAt: supportTickets.updatedAt,
};

const priorityOrder = sql`case ${supportTickets.priority} when 'URGENT' then 0 when 'HIGH' then 1 when 'NORMAL' then 2 else 3 end`;

/** The team's queue. Open requests by default, most urgent first, then oldest first so nothing waits forever. */
export async function listTickets(db: Db, ctx: ServiceContext, rawQuery: unknown = {}) {
  const parsed = ticketQuerySchema.safeParse(rawQuery);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid filter");
  const q = parsed.data;
  const statusFilter =
    q.status === "ALL" ? undefined : q.status === "OPEN" ? inArray(supportTickets.status, [...openTicketStatuses]) : eq(supportTickets.status, q.status);
  const search = q.q ? `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const rows = await db
    .select(listColumns)
    .from(supportTickets)
    .innerJoin(companies, eq(companies.id, supportTickets.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, supportTickets.projectId))
    .leftJoin(user, eq(user.id, supportTickets.assigneeId))
    .where(
      and(
        eq(supportTickets.orgId, ctx.orgId),
        statusFilter,
        q.kind ? eq(supportTickets.kind, q.kind) : undefined,
        q.companyId ? eq(supportTickets.companyId, q.companyId) : undefined,
        q.assigneeId === "none" ? sql`${supportTickets.assigneeId} is null` : q.assigneeId ? eq(supportTickets.assigneeId, q.assigneeId) : undefined,
        search ? or(ilike(supportTickets.title, search), ilike(supportTickets.message, search), ilike(supportTickets.summary, search), ilike(companies.name, search)) : undefined
      )
    )
    .orderBy(q.status === "OPEN" ? priorityOrder : desc(supportTickets.updatedAt), asc(supportTickets.createdAt))
    .limit(300);
  return ok(rows);
}

async function findTicket(db: Db, ctx: ServiceContext, id: string) {
  const rows = await db.select().from(supportTickets).where(and(eq(supportTickets.id, id), eq(supportTickets.orgId, ctx.orgId))).limit(1);
  return rows[0] ?? null;
}

/** One request with its full thread, internal notes included. */
export async function getTicket(db: Db, ctx: ServiceContext, id: string) {
  const rows = await db
    .select({ ...listColumns, ticket: supportTickets })
    .from(supportTickets)
    .innerJoin(companies, eq(companies.id, supportTickets.companyId))
    .leftJoin(deliveryProjects, eq(deliveryProjects.id, supportTickets.projectId))
    .leftJoin(user, eq(user.id, supportTickets.assigneeId))
    .where(and(eq(supportTickets.id, id), eq(supportTickets.orgId, ctx.orgId)))
    .limit(1);
  const row = rows[0];
  if (!row) return fail("NOT_FOUND", "Request not found");
  const { ticket, ...summary } = row;
  const projects = await db
    .select({ id: deliveryProjects.id, name: deliveryProjects.name })
    .from(deliveryProjects)
    .where(and(eq(deliveryProjects.orgId, ctx.orgId), eq(deliveryProjects.companyId, ticket.companyId)))
    .orderBy(asc(deliveryProjects.name));
  const updates = (await updatesFor(db, [id])).get(id) ?? [];
  return ok({
    ...summary,
    message: ticket.message,
    summary: ticket.summary,
    hasAudio: Boolean(ticket.audioPath),
    audioSeconds: ticket.audioSeconds,
    triageModel: ticket.triageModel,
    resolution: ticket.resolution,
    resolvedAt: ticket.resolvedAt,
    createdByEmail: ticket.createdByEmail,
    projects,
    updates,
  });
}

/**
 * Team edits: kind, priority, title, summary, status, assignee, project, or the transcript. Each status
 * change and assignment is written to the thread. Assigning someone emails them when Gmail is connected.
 */
export async function updateTicket(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, deps: Deps = {}) {
  const parsed = ticketPatchSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid change", parsed.error.flatten());
  const patch = parsed.data;
  const ticket = await findTicket(db, ctx, id);
  if (!ticket) return fail("NOT_FOUND", "Request not found");

  if (patch.assigneeId && !(await isStaffMember(db, ctx.orgId, patch.assigneeId))) return fail("NOT_FOUND", "Team member not found");
  if (patch.projectId) {
    const p = await db
      .select({ id: deliveryProjects.id })
      .from(deliveryProjects)
      .where(and(eq(deliveryProjects.id, patch.projectId), eq(deliveryProjects.companyId, ticket.companyId), eq(deliveryProjects.orgId, ctx.orgId)))
      .limit(1);
    if (p.length === 0) return fail("NOT_FOUND", "Project not found for this client");
  }

  const statusChanged = patch.status !== undefined && patch.status !== ticket.status;
  const assigneeChanged = patch.assigneeId !== undefined && patch.assigneeId !== ticket.assigneeId;
  const now = new Date();
  const [row] = await db
    .update(supportTickets)
    .set({ ...patch, ...(statusChanged && ticket.status === "RESOLVED" ? { resolvedAt: null } : {}), updatedAt: now })
    .where(eq(supportTickets.id, id))
    .returning();

  if (statusChanged) {
    await addUpdate(db, { orgId: ctx.orgId, ticketId: id, authorRole: "TEAM", authorName: actorName, authorUserId: ctx.userId, statusFrom: ticket.status, statusTo: patch.status });
  }
  let assigneeEmailed = false;
  if (assigneeChanged) {
    const assignee = patch.assigneeId ? (await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, patch.assigneeId)).limit(1))[0] : null;
    await addUpdate(db, {
      orgId: ctx.orgId,
      ticketId: id,
      authorRole: "TEAM",
      authorName: actorName,
      authorUserId: ctx.userId,
      body: assignee ? `Assigned to ${assignee.name}` : "Unassigned",
      internal: true,
    });
    if (assignee?.email && patch.assigneeId !== ctx.userId && deps.mail !== null) {
      const company = (await db.select({ name: companies.name }).from(companies).where(eq(companies.id, row.companyId)).limit(1))[0];
      const content = ticketAssigned({
        number: row.number,
        title: row.title,
        clientName: company?.name ?? "A client",
        kind: ticketKindLabels[row.kind as keyof typeof ticketKindLabels] ?? row.kind,
        priority: row.priority,
        summary: row.summary,
        ticketId: row.id,
      });
      const mailed = await sendTicketMail(
        db,
        ctx,
        { to: assignee.email, ...content, ticketId: row.id, companyId: row.companyId, idempotencyKey: `ticket-assign:${row.id}:${patch.assigneeId}:${now.getTime()}` },
        { provider: deps.mail }
      );
      assigneeEmailed = mailed.ok && mailed.data.status === "SENT";
    }
  }
  await logActivity({ actorId: ctx.userId, action: "ticket.updated", module: "support", entityType: "ticket", entityId: id, metadata: { fields: Object.keys(patch) } }, db);
  return ok({ id: row.id, status: row.status, assigneeEmailed });
}

/** Runs the AI triage again, for example after the team typed the transcript of a voice note. */
export async function reanalyseTicket(db: Db, ctx: ServiceContext, id: string, deps: Deps = {}) {
  const ticket = await findTicket(db, ctx, id);
  if (!ticket) return fail("NOT_FOUND", "Request not found");
  if (!ticket.message.trim()) return fail("VALIDATION", "Add the transcript first: there is nothing to read yet");
  const company = (await db.select({ name: companies.name }).from(companies).where(eq(companies.id, ticket.companyId)).limit(1))[0];
  const project = ticket.projectId
    ? (await db.select({ name: deliveryProjects.name }).from(deliveryProjects).where(eq(deliveryProjects.id, ticket.projectId)).limit(1))[0]
    : null;
  const triage = await triageMessage({ message: ticket.message, clientName: company?.name, projectName: project?.name }, deps.triage);
  const [row] = await db
    .update(supportTickets)
    .set({
      language: triage.language,
      kind: triage.kind,
      priority: triage.priority,
      title: triage.title,
      summary: triage.summary,
      triage: triage.source,
      triageModel: triage.model,
      updatedAt: new Date(),
    })
    .where(eq(supportTickets.id, id))
    .returning();
  await logActivity({ actorId: ctx.userId, action: "ticket.reanalysed", module: "support", entityType: "ticket", entityId: id, metadata: { triage: triage.source } }, db);
  return ok({ id: row.id, triage: row.triage, kind: row.kind, priority: row.priority, title: row.title, summary: row.summary, language: row.language });
}

/** A reply to the client, or an internal note (never shown to the client). */
export async function addTeamUpdate(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown) {
  const parsed = ticketUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid note");
  const ticket = await findTicket(db, ctx, id);
  if (!ticket) return fail("NOT_FOUND", "Request not found");
  const row = await addUpdate(db, { orgId: ctx.orgId, ticketId: id, authorRole: "TEAM", authorName: actorName, authorUserId: ctx.userId, body: parsed.data.body, internal: parsed.data.internal });
  // A public answer to a new request means someone is on it.
  if (!parsed.data.internal && ticket.status === "NEW") {
    await db.update(supportTickets).set({ status: "IN_PROGRESS", updatedAt: new Date() }).where(eq(supportTickets.id, id));
    await addUpdate(db, { orgId: ctx.orgId, ticketId: id, authorRole: "SYSTEM", authorName: "", statusFrom: "NEW", statusTo: "IN_PROGRESS" });
  } else {
    await db.update(supportTickets).set({ updatedAt: new Date() }).where(eq(supportTickets.id, id));
  }
  await logActivity({ actorId: ctx.userId, action: parsed.data.internal ? "ticket.noted" : "ticket.replied", module: "support", entityType: "ticket", entityId: id }, db);
  return ok(row);
}

/**
 * The developer is done. The note is what the client reads in the portal and in the email, so it should
 * say what changed in their words. Email goes to whoever sent the request, when Gmail is connected.
 */
export async function resolveTicket(db: Db, ctx: ServiceContext, actorName: string, id: string, raw: unknown, deps: Deps = {}) {
  const parsed = ticketResolveSchema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid resolution");
  const ticket = await findTicket(db, ctx, id);
  if (!ticket) return fail("NOT_FOUND", "Request not found");
  if (!isOpen(ticket.status)) return fail("CONFLICT", "This request is already resolved or closed");

  const now = new Date();
  const [row] = await db
    .update(supportTickets)
    .set({ status: "RESOLVED", resolution: parsed.data.resolution, resolvedAt: now, updatedAt: now })
    .where(eq(supportTickets.id, id))
    .returning();
  await addUpdate(db, {
    orgId: ctx.orgId,
    ticketId: id,
    authorRole: "TEAM",
    authorName: actorName,
    authorUserId: ctx.userId,
    body: parsed.data.resolution,
    statusFrom: ticket.status,
    statusTo: "RESOLVED",
  });

  let clientEmailed = false;
  let mailNote: string | null = null;
  if (parsed.data.notify && ticket.createdByEmail && deps.mail !== null) {
    const content = ticketResolved({ number: row.number, title: row.title, resolution: parsed.data.resolution });
    const mailed = await sendTicketMail(
      db,
      ctx,
      { to: ticket.createdByEmail, ...content, ticketId: id, companyId: row.companyId, idempotencyKey: `ticket-resolved:${id}:${now.getTime()}` },
      { provider: deps.mail }
    );
    clientEmailed = mailed.ok && mailed.data.status === "SENT";
    mailNote = mailed.ok ? (clientEmailed ? null : "The email is queued and will be retried.") : mailed.error;
  }
  await logActivity({ actorId: ctx.userId, action: "ticket.resolved", module: "support", entityType: "ticket", entityId: id, metadata: { clientEmailed } }, db);
  return ok({ id, status: row.status, clientEmailed, mailNote });
}

const toTaskPriority = { URGENT: "HIGH", HIGH: "HIGH", NORMAL: "MEDIUM", LOW: "LOW" } as const;

/** Puts the request on the project's task board for the developers, and links the two. */
export async function createTaskFromTicket(db: Db, ctx: ServiceContext, actorName: string, id: string) {
  const ticket = await findTicket(db, ctx, id);
  if (!ticket) return fail("NOT_FOUND", "Request not found");
  if (ticket.taskId) return fail("CONFLICT", "A task already exists for this request");
  if (!ticket.projectId) return fail("VALIDATION", "Choose the client's project first");
  const kindLabel = ticketKindLabels[ticket.kind as keyof typeof ticketKindLabels] ?? ticket.kind;
  const description = [
    `${kindLabel} from client request #${ticket.number}.`,
    "",
    ticket.summary,
    ...(ticket.message && ticket.message !== ticket.summary ? ["", "Client's words:", ticket.message] : []),
  ]
    .join("\n")
    .slice(0, 4000);
  const created = await createTask(db, ctx, ticket.projectId, {
    title: `#${ticket.number} ${ticket.title}`.slice(0, 200),
    description,
    status: "TODO",
    priority: toTaskPriority[ticket.priority as keyof typeof toTaskPriority] ?? "MEDIUM",
  });
  if (!created.ok) return created;
  const moveOn = ticket.status === "NEW";
  await db
    .update(supportTickets)
    .set({ taskId: created.data.id, ...(moveOn ? { status: "IN_PROGRESS" } : {}), updatedAt: new Date() })
    .where(eq(supportTickets.id, id));
  await addUpdate(db, {
    orgId: ctx.orgId,
    ticketId: id,
    authorRole: "TEAM",
    authorName: actorName,
    authorUserId: ctx.userId,
    body: "Added to the project task board",
    internal: true,
  });
  if (moveOn) await addUpdate(db, { orgId: ctx.orgId, ticketId: id, authorRole: "SYSTEM", authorName: "", statusFrom: "NEW", statusTo: "IN_PROGRESS" });
  return ok({ id, taskId: created.data.id, projectId: ticket.projectId });
}

export async function getTicketAudio(db: Db, ctx: ServiceContext, id: string, storage: Storage = supabaseStorage) {
  const ticket = await findTicket(db, ctx, id);
  if (!ticket?.audioPath) return fail("NOT_FOUND", "No voice note on this request");
  const bytes = await storage.get(VOICE_BUCKET, ticket.audioPath);
  if (!bytes) return fail("NOT_FOUND", "The voice note file is missing");
  return ok({ bytes, mime: ticket.audioMime ?? "audio/webm" });
}

/** New requests, and ones being worked on with nobody assigned, for the notification bell. */
export async function ticketNotices(db: Db, ctx: ServiceContext) {
  return db
    .select({ id: supportTickets.id, number: supportTickets.number, title: supportTickets.title, priority: supportTickets.priority, kind: supportTickets.kind, companyName: companies.name })
    .from(supportTickets)
    .innerJoin(companies, eq(companies.id, supportTickets.companyId))
    .where(
      and(
        eq(supportTickets.orgId, ctx.orgId),
        or(eq(supportTickets.status, "NEW"), and(eq(supportTickets.status, "IN_PROGRESS"), sql`${supportTickets.assigneeId} is null`))
      )
    )
    .orderBy(priorityOrder, asc(supportTickets.createdAt))
    .limit(20);
}
