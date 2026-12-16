import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { newId } from "@/lib/ids";
import { ts } from "./_cols";

export const requestChannelValues = ["TEXT", "VOICE"] as const;
export type RequestChannel = (typeof requestChannelValues)[number];

/** What the client is asking for. CHANGE is an add-on or update to something that exists. */
export const requestKindValues = ["BUG", "CHANGE", "FEATURE", "MAINTENANCE", "QUESTION", "OTHER"] as const;
export type RequestKind = (typeof requestKindValues)[number];

export const requestPriorityValues = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type RequestPriority = (typeof requestPriorityValues)[number];

export const requestStatusValues = ["NEW", "ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "CLOSED", "WONT_DO"] as const;
export type RequestStatus = (typeof requestStatusValues)[number];

/** PENDING: waiting for AI. DONE: read by the model. FALLBACK: read by keywords (no key, refusal or error). FAILED: nothing could be read yet. */
export const requestAiStatusValues = ["PENDING", "DONE", "FALLBACK", "FAILED"] as const;
export type RequestAiStatus = (typeof requestAiStatusValues)[number];

export const requestLanguageValues = ["en", "hi", "hinglish", "other"] as const;
export type RequestLanguage = (typeof requestLanguageValues)[number];

/** Extra things the AI pulled out of the message. Shown to the team only. */
export type RequestDetails = {
  whereInApp?: string | null;
  whatHappens?: string | null;
  expected?: string | null;
  steps?: string[];
  clarifyingQuestion?: string | null;
  confidence?: number | null;
};

/**
 * A text or voice note a client sent from the portal: a bug report, a change, a new feature, maintenance or a question.
 * The client's own words stay as sent (`client_text`, `transcript`); the AI's reading (`kind`, `title`, `summary`, ...) can
 * be corrected by the team. `number` is `REQ-<n>`, one series per organisation.
 */
export const clientRequests = pgTable(
  "client_requests",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    number: integer("number").notNull(),
    companyId: text("company_id").notNull(),
    projectId: text("project_id"),
    submittedByUserId: text("submitted_by_user_id"),
    submittedByName: text("submitted_by_name").notNull().default(""),
    submittedByEmail: text("submitted_by_email"),
    channel: text("channel").notNull().default("TEXT"),
    clientText: text("client_text").notNull().default(""),
    audioKey: text("audio_key"),
    audioMime: text("audio_mime"),
    audioBytes: integer("audio_bytes"),
    audioSeconds: integer("audio_seconds"),
    transcript: text("transcript"),
    language: text("language"),
    kind: text("kind").notNull().default("OTHER"),
    priority: text("priority").notNull().default("NORMAL"),
    title: text("title").notNull().default(""),
    summary: text("summary").notNull().default(""),
    details: jsonb("details").$type<RequestDetails>().notNull().default({}),
    /** A short reply to the client in their own language, written by the AI. Shown to the client. */
    clientAck: text("client_ack"),
    aiStatus: text("ai_status").notNull().default("PENDING"),
    aiModel: text("ai_model"),
    aiError: text("ai_error"),
    aiAt: ts("ai_at"),
    /** The team corrected the AI's reading; a re-run then leaves kind, priority, title and summary alone. */
    editedByTeam: boolean("edited_by_team").notNull().default(false),
    status: text("status").notNull().default("NEW"),
    assigneeUserId: text("assignee_user_id"),
    assigneeFreelancerId: text("assignee_freelancer_id"),
    taskId: text("task_id"),
    resolutionNote: text("resolution_note"),
    resolvedAt: ts("resolved_at"),
    resolvedBy: text("resolved_by"),
    /** Last time the team changed something the client can see. The portal marks it as new until the client opens it. */
    clientUpdatedAt: ts("client_updated_at"),
    clientSeenAt: ts("client_seen_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_client_requests_org_number").on(t.orgId, t.number),
    index("idx_client_requests_org_status").on(t.orgId, t.status, t.createdAt),
    index("idx_client_requests_company").on(t.companyId, t.createdAt),
    index("idx_client_requests_ai").on(t.aiStatus, t.createdAt),
  ]
).enableRLS();

export const requestUpdateKindValues = ["COMMENT", "STATUS", "ASSIGNED", "TASK", "AI", "REOPENED"] as const;
export type RequestUpdateKind = (typeof requestUpdateKindValues)[number];

/** The thread on a request. `internal` updates are for the team only; the client sees the rest. */
export const clientRequestUpdates = pgTable(
  "client_request_updates",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    requestId: text("request_id")
      .notNull()
      .references(() => clientRequests.id, { onDelete: "cascade" }),
    authorRole: text("author_role").notNull(), // TEAM | CLIENT | SYSTEM
    authorName: text("author_name").notNull().default(""),
    authorUserId: text("author_user_id"),
    kind: text("kind").notNull().default("COMMENT"),
    body: text("body").notNull().default(""),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    internal: boolean("internal").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("idx_client_request_updates_request").on(t.requestId, t.createdAt)]
).enableRLS();
