import { z } from "zod";

/** What a client request is about. CHANGE is an update to something that exists; FEATURE is new development. */
export const requestKinds = ["BUG", "CHANGE", "FEATURE", "MAINTENANCE", "QUESTION"] as const;
export type RequestKind = (typeof requestKinds)[number];
export const requestPriorities = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export type RequestPriority = (typeof requestPriorities)[number];
export const requestStatuses = ["NEW", "TRIAGED", "IN_PROGRESS", "RESOLVED", "CLOSED", "WONT_DO"] as const;
export type RequestStatus = (typeof requestStatuses)[number];
export const requestLanguages = ["en", "hi", "hinglish"] as const;

export const requestKindLabels: Record<RequestKind, string> = {
  BUG: "Bug",
  CHANGE: "Change to existing",
  FEATURE: "New feature",
  MAINTENANCE: "Maintenance",
  QUESTION: "Question",
};
export const requestPriorityLabels: Record<RequestPriority, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", URGENT: "Urgent" };
export const requestStatusLabels: Record<RequestStatus, string> = {
  NEW: "New",
  TRIAGED: "Seen by the team",
  IN_PROGRESS: "In progress",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  WONT_DO: "Not planned",
};
/** Requests the team still has to act on. */
export const openRequestStatuses: readonly RequestStatus[] = ["NEW", "TRIAGED", "IN_PROGRESS"];

export const MAX_REQUEST_TEXT = 4000;
/** Vercel functions take request bodies up to about 4.5 MB; at 32 kbit/s this is over 15 minutes of speech. */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 5 * 60;
export const audioTypes = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"] as const;

const optionalId = z
  .string()
  .trim()
  .max(100)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

/** The text parts of a client submission. The audio, if any, comes alongside as a file. */
export const clientRequestInputSchema = z.object({
  body: z.string().trim().max(MAX_REQUEST_TEXT, "Keep it under 4000 characters").default(""),
  transcript: z.string().trim().max(MAX_REQUEST_TEXT).default(""),
  projectId: optionalId,
  audioSeconds: z.coerce.number().int().min(0).max(60 * 30).optional(),
});
export type ClientRequestInput = z.infer<typeof clientRequestInputSchema>;

export const clientRequestReplySchema = z.object({
  action: z.enum(["CONFIRM", "REOPEN", "COMMENT"]),
  body: z.string().trim().max(2000).default(""),
});

export const requestListQuerySchema = z.object({
  status: z.enum([...requestStatuses, "OPEN", "ALL"]).default("OPEN"),
  kind: z.enum(requestKinds).optional(),
  companyId: z.string().trim().max(100).optional(),
  mine: z.enum(["1", "0"]).optional(),
  q: z.string().trim().max(200).optional(),
});

export const requestPatchSchema = z.object({
  kind: z.enum(requestKinds).optional(),
  priority: z.enum(requestPriorities).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  summary: z.string().trim().max(4000).optional(),
  status: z.enum(["TRIAGED", "IN_PROGRESS"]).optional(),
  assigneeUserId: optionalId,
  projectId: optionalId,
});

export const requestNoteSchema = z.object({
  body: z.string().trim().min(1, "Write the note").max(4000),
  public: z.boolean().default(false),
});

export const requestResolveSchema = z.object({
  outcome: z.enum(["RESOLVED", "WONT_DO"]).default("RESOLVED"),
  note: z.string().trim().min(1, "Tell the client what was done").max(4000),
  notify: z.boolean().default(true),
});

export const requestTaskSchema = z.object({
  projectId: optionalId,
  assigneeId: optionalId,
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
