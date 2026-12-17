import { boolean, index, integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { newId } from "@/lib/ids";
import { ts } from "./_cols";
import { companies } from "./crm";
import { deliveryProjects } from "./delivery";
import { projectTasks } from "./team";

export type RequestAiDetails = { steps?: string[]; acceptance?: string[]; area?: string };

/**
 * A request from a client: a text or voice note sent from the client portal, read by Claude and turned into a ticket
 * for the team. The client's own words (`body`, `transcript`, the audio) are kept as sent; the AI fields sit beside them.
 */
export const clientRequests = pgTable(
  "client_requests",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => deliveryProjects.id, { onDelete: "set null" }),
    submittedBy: text("submitted_by"),
    submittedByName: text("submitted_by_name").notNull().default(""),
    channel: text("channel").notNull().default("TEXT"), // TEXT | VOICE
    body: text("body").notNull().default(""),
    transcript: text("transcript"),
    audioPath: text("audio_path"),
    audioType: text("audio_type"),
    audioSeconds: integer("audio_seconds"),

    kind: text("kind").notNull().default("QUESTION"),
    title: text("title").notNull().default(""),
    summary: text("summary").notNull().default(""),
    priority: text("priority").notNull().default("MEDIUM"),
    language: text("language"),
    aiDetails: jsonb("ai_details").$type<RequestAiDetails>(),
    aiReply: text("ai_reply"),
    aiStatus: text("ai_status").notNull().default("PENDING"), // PENDING | DONE | FAILED | SKIPPED
    aiModel: text("ai_model"),
    aiError: text("ai_error"),
    triagedAt: ts("triaged_at"),

    status: text("status").notNull().default("NEW"),
    assigneeUserId: text("assignee_user_id"),
    taskId: text("task_id").references(() => projectTasks.id, { onDelete: "set null" }),
    resolutionNote: text("resolution_note"),
    resolvedAt: ts("resolved_at"),
    closedAt: ts("closed_at"),
    /** Last time the client opened their requests; a team update after it shows as new. */
    clientSeenAt: ts("client_seen_at"),
    /** Last time the team changed something the client can see. */
    clientUpdatedAt: ts("client_updated_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("idx_client_requests_org_status").on(t.orgId, t.status, t.createdAt),
    index("idx_client_requests_company").on(t.companyId, t.createdAt),
    index("idx_client_requests_assignee").on(t.assigneeUserId),
  ]
).enableRLS();

/** The timeline of a request. `public` events are shown to the client; the rest stay with the team. */
export const clientRequestEvents = pgTable(
  "client_request_events",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    requestId: text("request_id")
      .notNull()
      .references(() => clientRequests.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // CREATED | TRIAGED | STATUS | ASSIGNED | NOTE | RESOLVED | REOPENED | CONFIRMED | TASK
    authorRole: text("author_role").notNull(), // TEAM | CLIENT | SYSTEM
    authorName: text("author_name").notNull().default(""),
    authorUserId: text("author_user_id"),
    body: text("body").notNull().default(""),
    public: boolean("public").notNull().default(false),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("idx_client_request_events_request").on(t.requestId, t.createdAt)]
).enableRLS();
