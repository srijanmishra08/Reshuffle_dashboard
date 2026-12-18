import { z } from "zod";

/** What a client request is about. Problem, add-on and maintenance in the client's words. */
export const requestKindValues = ["BUG", "CHANGE", "FEATURE", "MAINTENANCE", "QUESTION"] as const;
export type RequestKind = (typeof requestKindValues)[number];
export const requestKindLabels: Record<RequestKind, string> = {
  BUG: "Bug",
  CHANGE: "Change",
  FEATURE: "New feature",
  MAINTENANCE: "Maintenance",
  QUESTION: "Question",
};

export const requestPriorityValues = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export type RequestPriority = (typeof requestPriorityValues)[number];

export const requestLanguageValues = ["EN", "HI", "HINGLISH", "OTHER"] as const;
export type RequestLanguage = (typeof requestLanguageValues)[number];
export const requestLanguageLabels: Record<RequestLanguage, string> = { EN: "English", HI: "Hindi", HINGLISH: "Hinglish", OTHER: "Other" };

export const requestStatusValues = ["NEW", "TRIAGED", "ASSIGNED", "IN_PROGRESS", "RESOLVED", "CLOSED", "DECLINED"] as const;
export type RequestStatus = (typeof requestStatusValues)[number];
export const requestStatusLabels: Record<RequestStatus, string> = {
  NEW: "Received",
  TRIAGED: "Reviewed",
  ASSIGNED: "Assigned",
  IN_PROGRESS: "Being worked on",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  DECLINED: "Declined",
};
/** Requests the dev team still has to act on. */
export const openRequestStatuses: readonly RequestStatus[] = ["NEW", "TRIAGED", "ASSIGNED", "IN_PROGRESS"];

/**
 * Status rules as config. The team moves a request forward (or back to ASSIGNED); RESOLVED and DECLINED need a note
 * for the client and use their own actions; only the client closes or reopens a resolved request.
 */
const teamMoves: Record<RequestStatus, readonly RequestStatus[]> = {
  NEW: ["TRIAGED", "ASSIGNED", "IN_PROGRESS"],
  TRIAGED: ["ASSIGNED", "IN_PROGRESS"],
  ASSIGNED: ["IN_PROGRESS", "TRIAGED"],
  IN_PROGRESS: ["ASSIGNED"],
  RESOLVED: ["IN_PROGRESS"],
  CLOSED: [],
  DECLINED: ["TRIAGED"],
};

export function canTeamMove(from: RequestStatus, to: RequestStatus): boolean {
  return teamMoves[from].includes(to);
}
export function isOpenRequest(status: string): boolean {
  return (openRequestStatuses as readonly string[]).includes(status);
}

export const isRequestStatus = (v: unknown): v is RequestStatus => typeof v === "string" && (requestStatusValues as readonly string[]).includes(v);

export const MAX_REQUEST_TEXT = 4000;
/** Vercel refuses request bodies over 4.5 MB; at browser voice quality this is well over five minutes. */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 300;
export const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-m4a", "audio/aac"] as const;

const text = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters`);

/** A request from the portal. A voice note arrives as multipart; the route reads these same fields from the form. */
export const clientRequestSchema = z.object({
  message: text(MAX_REQUEST_TEXT).default(""),
  transcript: text(MAX_REQUEST_TEXT).optional(),
  projectId: z.string().trim().min(1).max(64).optional().nullable(),
  audioSeconds: z.coerce.number().int().min(0).max(3600).optional(),
});

/** The client confirms the fix or says it is still a problem (the reason is then required). */
export const clientFeedbackSchema = z
  .object({ fixed: z.boolean(), body: text(2000).default("") })
  .refine((v) => v.fixed || v.body.length > 0, { message: "Tell us what is still wrong", path: ["body"] });

export const requestMessageSchema = z.object({ body: text(4000).min(1, "Write a message") });
export const teamMessageSchema = requestMessageSchema.extend({ internal: z.boolean().default(false) });

/** The team corrects the triage, the transcript or the project. */
export const requestPatchSchema = z
  .object({
    kind: z.enum(requestKindValues),
    priority: z.enum(requestPriorityValues),
    language: z.enum(requestLanguageValues),
    title: text(200).min(1, "Give it a title"),
    summary: text(4000),
    transcript: text(MAX_REQUEST_TEXT),
    projectId: z.string().trim().min(1).max(64).nullable(),
  })
  .partial();

export const requestAssignSchema = z
  .object({
    assigneeUserId: z.string().trim().min(1).max(64).nullable().optional(),
    assigneeFreelancerId: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .refine((v) => !(v.assigneeUserId && v.assigneeFreelancerId), { message: "Assign one person: a team member or a freelancer" });

export const requestStatusSchema = z.object({ status: z.enum(requestStatusValues), note: text(2000).default("") });
export const requestResolveSchema = z.object({ resolution: text(4000).min(1, "Tell the client what was done") });
export const requestDeclineSchema = z.object({ reason: text(2000).min(1, "Tell the client why") });

export const requestListQuerySchema = z.object({
  status: z.enum([...requestStatusValues, "OPEN", "ALL"]).default("OPEN"),
  kind: z.enum(requestKindValues).optional(),
  companyId: z.string().trim().min(1).max(64).optional(),
  assignee: z.enum(["me", "unassigned"]).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/** REQ-12 */
export const requestRef = (ref: number) => `REQ-${ref}`;
