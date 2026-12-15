import { z } from "zod";

/** Client requests (text and voice notes from the portal). Shared by the services, routes and forms. */

export const requestTypes = ["BUG", "CHANGE", "FEATURE", "MAINTENANCE", "QUESTION", "OTHER"] as const;
export type RequestType = (typeof requestTypes)[number];
export const requestTypeLabels: Record<RequestType, string> = {
  BUG: "Bug",
  CHANGE: "Change to existing",
  FEATURE: "New feature",
  MAINTENANCE: "Maintenance",
  QUESTION: "Question",
  OTHER: "Other",
};

export const requestPriorities = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type RequestPriority = (typeof requestPriorities)[number];
export const requestPriorityLabels: Record<RequestPriority, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };

export const requestStatuses = ["NEW", "ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "CLOSED", "DECLINED"] as const;
export type RequestStatus = (typeof requestStatuses)[number];
export const requestStatusLabels: Record<RequestStatus, string> = {
  NEW: "New",
  ACKNOWLEDGED: "Acknowledged",
  IN_PROGRESS: "In progress",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  DECLINED: "Declined",
};
/** Statuses the team still has to act on. */
export const openRequestStatuses: readonly RequestStatus[] = ["NEW", "ACKNOWLEDGED", "IN_PROGRESS"];

export const requestLanguages = ["en", "hi", "hinglish", "other"] as const;
export const requestLanguageLabels: Record<string, string> = { en: "English", hi: "Hindi", hinglish: "Hinglish", other: "Other" };

/** Longest voice note accepted, in seconds and bytes. */
export const MAX_VOICE_SECONDS = 180;
/** Vercel caps a request body at 4.5 MB; a 3-minute Opus voice note is under 1 MB. */
export const MAX_VOICE_BYTES = 4 * 1024 * 1024;
export const voiceMimeTypes = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/aac", "audio/x-m4a"] as const;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

/** The text fields that come with a request (the audio, if any, arrives as a file next to them). */
export const requestSubmitSchema = z.object({
  text: optionalText(5000),
  projectId: optionalText(64),
  /** What the client's browser heard while recording, used when no speech-to-text service is set up. */
  browserTranscript: optionalText(5000),
  audioSeconds: z.coerce.number().int().min(0).max(MAX_VOICE_SECONDS + 5).optional(),
});
export type RequestSubmitInput = z.infer<typeof requestSubmitSchema>;

/** A client's reply on their own request. `reopen` puts a resolved request back in the team's queue. */
export const clientReplySchema = z.object({
  body: z.string().trim().min(1, "Write a reply").max(2000),
  reopen: z.boolean().default(false),
});

/** What the team can change on a request. A note, when given, is posted with the change. */
export const requestPatchSchema = z
  .object({
    status: z.enum(requestStatuses).optional(),
    type: z.enum(requestTypes).optional(),
    priority: z.enum(requestPriorities).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().max(5000).optional(),
    assigneeUserId: z.string().trim().max(64).nullable().optional(),
    projectId: z.string().trim().max(64).nullable().optional(),
    note: z.string().trim().max(2000).optional(),
    internal: z.boolean().default(false),
  })
  .refine((v) => Object.entries(v).some(([k, value]) => k !== "internal" && value !== undefined), { message: "Nothing to change" });

export const requestNoteSchema = z.object({
  body: z.string().trim().min(1, "Write a note").max(2000),
  internal: z.boolean().default(false),
});

/** Turn a request into a task on the project's board. */
export const requestTaskSchema = z.object({
  projectId: z.string().trim().min(1).max(64).optional(),
  assigneeId: z.string().trim().max(64).nullable().optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

export const requestListQuerySchema = z.object({
  status: z.enum([...requestStatuses, "OPEN", "ALL"]).default("OPEN"),
  type: z.enum(requestTypes).optional(),
  companyId: z.string().max(64).optional(),
  q: z.string().trim().max(100).optional(),
});

/** What AI triage returns. Kept here so the fake used in tests and the real call agree. */
export const triageResultSchema = z.object({
  type: z.enum(requestTypes),
  priority: z.enum(requestPriorities),
  language: z.enum(requestLanguages),
  title: z.string(),
  summary: z.string(),
  affected_area: z.string(),
  steps_to_reproduce: z.array(z.string()),
  expected_result: z.string(),
  acceptance_criteria: z.array(z.string()),
  client_acknowledgement: z.string(),
  english_translation: z.string(),
});
export type TriageResult = z.infer<typeof triageResultSchema>;
