import { boolean, index, integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { newId } from "@/lib/ids";
import { ts } from "./_cols";
import { companies } from "./crm";
import { deliveryProjects } from "./delivery";

/**
 * Requests a client sends from the portal, typed or spoken (Hindi, English or Hinglish). Each one is a ticket:
 * AI triage fills type, priority, title and summary; the team works it and the client sees every public update.
 */
export const clientRequests = pgTable(
  "client_requests",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id").references(() => deliveryProjects.id, { onDelete: "set null" }),
    submittedByUserId: text("submitted_by_user_id"),
    submittedByName: text("submitted_by_name"),
    /** TEXT or VOICE. */
    channel: text("channel").notNull(),
    /** What the client typed (or typed alongside a voice note). */
    clientText: text("client_text"),
    audioPath: text("audio_path"),
    audioMime: text("audio_mime"),
    audioBytes: integer("audio_bytes"),
    audioSeconds: integer("audio_seconds"),
    transcript: text("transcript"),
    /** SERVER (speech-to-text service), BROWSER (the client's browser) or null. */
    transcriptSource: text("transcript_source"),
    /** en, hi, hinglish or other, as judged by triage. */
    language: text("language"),
    type: text("type").notNull().default("OTHER"),
    priority: text("priority").notNull().default("NORMAL"),
    title: text("title").notNull(),
    summary: text("summary"),
    /** Steps to reproduce, expected result, acceptance criteria, affected area, client acknowledgement. */
    details: jsonb("details"),
    aiStatus: text("ai_status").notNull().default("PENDING"),
    aiModel: text("ai_model"),
    aiError: text("ai_error"),
    triagedAt: ts("triaged_at"),
    status: text("status").notNull().default("NEW"),
    assigneeUserId: text("assignee_user_id"),
    assigneeFreelancerId: text("assignee_freelancer_id"),
    taskId: text("task_id"),
    resolutionNote: text("resolution_note"),
    resolvedAt: ts("resolved_at"),
    resolvedBy: text("resolved_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("idx_client_requests_org_status").on(t.orgId, t.status, t.createdAt),
    index("idx_client_requests_company").on(t.companyId, t.createdAt),
  ]
).enableRLS();

/** The history of a request: status changes and notes. Internal notes are never shown to the client. */
export const clientRequestUpdates = pgTable(
  "client_request_updates",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    requestId: text("request_id")
      .notNull()
      .references(() => clientRequests.id, { onDelete: "cascade" }),
    /** TEAM, CLIENT or SYSTEM. */
    authorRole: text("author_role").notNull(),
    authorName: text("author_name"),
    authorUserId: text("author_user_id"),
    /** NOTE, STATUS or RESOLUTION. */
    kind: text("kind").notNull().default("NOTE"),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    body: text("body"),
    internal: boolean("internal").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("idx_client_request_updates_request").on(t.requestId, t.createdAt)]
).enableRLS();
