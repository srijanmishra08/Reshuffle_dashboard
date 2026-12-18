import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { newId } from "@/lib/ids";
import { ts } from "./_cols";
import { legacyFreelancers } from "./core";
import { companies } from "./crm";
import { deliveryProjects } from "./delivery";
import { projectTasks } from "./team";

/**
 * Client requests: what a client tells us through the portal's text bar or voice button, filed by AI triage as a bug,
 * change, new feature, maintenance job or question, then worked on by the dev team. See docs/CLIENT-REQUESTS.md.
 */
export const clientRequests = pgTable(
  "client_requests",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    /** Per-organisation reference number, shown as REQ-<ref>. */
    ref: integer("ref").notNull(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id").references(() => deliveryProjects.id, { onDelete: "set null" }),
    /** TEXT or VOICE. */
    channel: text("channel").notNull().default("TEXT"),
    /** What the client typed (empty for a voice note without text). */
    message: text("message").notNull().default(""),
    /** Transcript of the voice note: from the browser, or typed or corrected by the team. */
    transcript: text("transcript"),
    audioPath: text("audio_path"),
    audioMime: text("audio_mime"),
    audioBytes: integer("audio_bytes"),
    audioSeconds: integer("audio_seconds"),
    /** Triage: EN, HI, HINGLISH, OTHER. */
    language: text("language"),
    /** BUG, CHANGE, FEATURE, MAINTENANCE, QUESTION. */
    kind: text("kind").notNull().default("QUESTION"),
    title: text("title").notNull().default(""),
    /** English summary of what the client wants. */
    summary: text("summary").notNull().default(""),
    /** LOW, MEDIUM, HIGH, URGENT. */
    priority: text("priority").notNull().default("MEDIUM"),
    /** The model that filed it, KEYWORDS when the keyword fallback did, or TEAM after a person edited the triage. */
    triagedBy: text("triaged_by"),
    /** AI extras: confidence, questions to ask back, affected area, why the AI was not used. */
    triage: jsonb("triage").$type<Record<string, unknown>>(),
    status: text("status").notNull().default("NEW"),
    assigneeUserId: text("assignee_user_id"),
    assigneeFreelancerId: text("assignee_freelancer_id").references(() => legacyFreelancers.id, { onDelete: "set null" }),
    /** Set when the request was sent to the project task board. */
    taskId: text("task_id").references(() => projectTasks.id, { onDelete: "set null" }),
    /** What was done, for the client. */
    resolution: text("resolution"),
    resolvedAt: ts("resolved_at"),
    closedAt: ts("closed_at"),
    submittedByUserId: text("submitted_by_user_id"),
    submittedByName: text("submitted_by_name").notNull().default(""),
    submittedByEmail: text("submitted_by_email"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_client_requests_org_ref").on(t.orgId, t.ref),
    index("idx_client_requests_org_status").on(t.orgId, t.status, t.createdAt),
    index("idx_client_requests_company").on(t.companyId, t.createdAt),
    index("idx_client_requests_freelancer").on(t.assigneeFreelancerId),
    index("idx_client_requests_submitter").on(t.submittedByUserId, t.createdAt),
  ]
).enableRLS();

/** The timeline of a request: created, triaged, assigned, status changes and messages. Internal events stay with the team. */
export const clientRequestEvents = pgTable(
  "client_request_events",
  {
    id: text("id").primaryKey().$defaultFn(newId),
    orgId: text("org_id").notNull().default("default"),
    requestId: text("request_id")
      .notNull()
      .references(() => clientRequests.id, { onDelete: "cascade" }),
    /** CREATED, TRIAGED, ASSIGNED, STATUS, COMMENT, RESOLVED, DECLINED, REOPENED, CLOSED, TASK. */
    kind: text("kind").notNull(),
    /** CLIENT, TEAM, FREELANCER, SYSTEM. */
    authorRole: text("author_role").notNull(),
    authorName: text("author_name").notNull().default(""),
    authorUserId: text("author_user_id"),
    body: text("body").notNull().default(""),
    /** For STATUS-type events: the status the request moved to. */
    status: text("status"),
    internal: boolean("internal").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("idx_client_request_events_request").on(t.requestId, t.createdAt)]
).enableRLS();
