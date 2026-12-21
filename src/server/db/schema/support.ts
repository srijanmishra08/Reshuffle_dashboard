import { boolean, index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { newId } from "@/lib/ids";
import { ts } from "./_cols";
import { companies } from "./crm";
import { deliveryProjects } from "./delivery";
import { projectTasks } from "./team";

const createdAt = () => ts("created_at").notNull().defaultNow();
const updatedAt = () => ts("updated_at").notNull().defaultNow();

/** How the client sent it: typed in the text bar or recorded in the voice bar. */
export const ticketChannelValues = ["TEXT", "VOICE"] as const;
export type TicketChannel = (typeof ticketChannelValues)[number];

/** What the client is asking for. Set by the AI triage, editable by the team. */
export const ticketKindValues = ["BUG", "CHANGE", "NEW_FEATURE", "MAINTENANCE", "QUESTION"] as const;
export type TicketKind = (typeof ticketKindValues)[number];

export const ticketPriorityValues = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type TicketPriority = (typeof ticketPriorityValues)[number];

/** The language the client wrote or spoke in. */
export const ticketLanguageValues = ["ENGLISH", "HINDI", "HINGLISH", "OTHER"] as const;
export type TicketLanguage = (typeof ticketLanguageValues)[number];

export const ticketStatusValues = ["NEW", "IN_PROGRESS", "WAITING_CLIENT", "RESOLVED", "CLOSED"] as const;
export type TicketStatus = (typeof ticketStatusValues)[number];

/**
 * How the summary was made. AI: the language model. RULES: the keyword fallback (no API key, or the
 * model failed or declined). PENDING: a voice note with no transcript yet, so there was nothing to read.
 */
export const ticketTriageValues = ["AI", "RULES", "PENDING"] as const;
export type TicketTriage = (typeof ticketTriageValues)[number];

/**
 * A request a client sent from the portal: a bug, a change, a new feature or maintenance.
 * The client's own words stay in `message` (typed text, or the transcript of a voice note);
 * `title` and `summary` are the English version the team works from.
 */
export const supportTickets = pgTable(
  "support_tickets",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    /** Consecutive per organisation, shown as #12. */
    number: integer("number").notNull(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id").references(() => deliveryProjects.id, { onDelete: "set null" }),
    channel: text("channel").notNull().default("TEXT"),
    message: text("message").notNull().default(""),
    /** Path inside the private voice-note bucket. */
    audioPath: text("audio_path"),
    audioMime: text("audio_mime"),
    audioSeconds: integer("audio_seconds"),
    language: text("language").notNull().default("ENGLISH"),
    kind: text("kind").notNull().default("QUESTION"),
    priority: text("priority").notNull().default("NORMAL"),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    triage: text("triage").notNull().default("RULES"),
    triageModel: text("triage_model"),
    status: text("status").notNull().default("NEW"),
    /** The team member working on it. */
    assigneeId: text("assignee_id"),
    /** The task on the project board made from this request, if any. */
    taskId: text("task_id").references(() => projectTasks.id, { onDelete: "set null" }),
    /** What was done, in words for the client. Required to resolve. */
    resolution: text("resolution"),
    resolvedAt: ts("resolved_at"),
    createdByUserId: text("created_by_user_id"),
    createdByName: text("created_by_name"),
    createdByEmail: text("created_by_email"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("uq_support_tickets_number").on(t.orgId, t.number),
    index("idx_support_tickets_org_status").on(t.orgId, t.status),
    index("idx_support_tickets_company").on(t.companyId),
  ]
).enableRLS();

/** The thread on a request: replies from the client and the team, and status changes. Internal notes never reach the client. */
export const ticketUpdates = pgTable(
  "ticket_updates",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "cascade" }),
    /** TEAM, CLIENT or SYSTEM. */
    authorRole: text("author_role").notNull(),
    authorName: text("author_name").notNull().default(""),
    authorUserId: text("author_user_id"),
    body: text("body").notNull().default(""),
    internal: boolean("internal").notNull().default(false),
    statusFrom: text("status_from"),
    statusTo: text("status_to"),
    createdAt: createdAt(),
  },
  (t) => [index("idx_ticket_updates_ticket").on(t.ticketId, t.createdAt)]
).enableRLS();
