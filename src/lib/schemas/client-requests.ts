import { z } from "zod";
import {
  requestKindValues,
  requestPriorityValues,
  requestStatusValues,
  type RequestKind,
  type RequestPriority,
  type RequestStatus,
} from "@/server/db/schema/client-requests";

export { requestKindValues, requestPriorityValues, requestStatusValues };
export type { RequestKind, RequestPriority, RequestStatus };

export const MAX_REQUEST_TEXT = 5000;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 300;

/** Audio types browsers record (Chrome/Android: webm or ogg; Safari/iOS: mp4) plus common uploads. Parameters such as `;codecs=opus` are ignored. */
export const audioTypes: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
};
export const baseMime = (mime: string) => mime.split(";")[0].trim().toLowerCase();

export const kindLabels: Record<RequestKind, string> = {
  BUG: "Bug",
  CHANGE: "Change / add-on",
  FEATURE: "New feature",
  MAINTENANCE: "Maintenance",
  QUESTION: "Question",
  OTHER: "Other",
};

export const priorityLabels: Record<RequestPriority, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };

/** Team-facing status names. */
export const statusLabels: Record<RequestStatus, string> = {
  NEW: "New",
  ACKNOWLEDGED: "Acknowledged",
  IN_PROGRESS: "In progress",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  WONT_DO: "Won't do",
};

/** What the client sees for each status. */
export const clientStatusLabels: Record<RequestStatus, string> = {
  NEW: "Received",
  ACKNOWLEDGED: "Seen by the team",
  IN_PROGRESS: "Being worked on",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  WONT_DO: "Not planned",
};

export const openStatuses: readonly RequestStatus[] = ["NEW", "ACKNOWLEDGED", "IN_PROGRESS"];

const transitions: Record<RequestStatus, readonly RequestStatus[]> = {
  NEW: ["ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "WONT_DO", "CLOSED"],
  ACKNOWLEDGED: ["IN_PROGRESS", "RESOLVED", "WONT_DO", "CLOSED"],
  IN_PROGRESS: ["ACKNOWLEDGED", "RESOLVED", "WONT_DO"],
  RESOLVED: ["CLOSED", "IN_PROGRESS", "ACKNOWLEDGED"],
  WONT_DO: ["ACKNOWLEDGED", "CLOSED"],
  CLOSED: ["ACKNOWLEDGED"],
};

export function canTransition(from: string, to: RequestStatus): boolean {
  return (transitions[from as RequestStatus] ?? []).includes(to);
}
export const nextStatuses = (from: string): readonly RequestStatus[] => transitions[from as RequestStatus] ?? [];

/** A client reply to one of these sends the request back to the team. */
export const reopenableByClient: readonly RequestStatus[] = ["RESOLVED", "WONT_DO"];

const id = z.string().trim().min(1).max(64);

/** The text part of a new request. The voice note, if any, arrives as a file next to it. */
export const requestCreateSchema = z.object({
  text: z.string().trim().max(MAX_REQUEST_TEXT, `Keep it under ${MAX_REQUEST_TEXT} characters`).default(""),
  projectId: id.nullable().optional(),
  audioSeconds: z.coerce.number().int().min(0).max(MAX_AUDIO_SECONDS * 2).nullable().optional(),
});

export const requestPatchSchema = z
  .object({
    kind: z.enum(requestKindValues).optional(),
    priority: z.enum(requestPriorityValues).optional(),
    title: z.string().trim().min(1, "Title is required").max(200).optional(),
    summary: z.string().trim().max(4000).optional(),
    projectId: id.nullable().optional(),
    assigneeUserId: id.nullable().optional(),
    assigneeFreelancerId: id.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");

export const requestStatusSchema = z
  .object({
    status: z.enum(requestStatusValues),
    note: z.string().trim().max(4000).optional(),
  })
  .refine((v) => v.status !== "RESOLVED" || (v.note ?? "").length > 0, { message: "Tell the client what was done", path: ["note"] })
  .refine((v) => v.status !== "WONT_DO" || (v.note ?? "").length > 0, { message: "Tell the client why", path: ["note"] });

export const requestCommentSchema = z.object({
  body: z.string().trim().min(1, "Write something first").max(4000),
  internal: z.boolean().default(true),
});

export const requestTaskSchema = z.object({
  projectId: id.nullable().optional(),
  assigneeFreelancerId: id.nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").nullable().optional(),
});

export const clientReplySchema = z.object({
  body: z.string().trim().min(1, "Write something first").max(MAX_REQUEST_TEXT),
});

export const requestListQuerySchema = z.object({
  status: z.enum([...requestStatusValues, "OPEN", "ALL"]).default("OPEN"),
  kind: z.enum(requestKindValues).optional(),
  companyId: id.optional(),
  q: z.string().trim().max(200).optional(),
});

export const requestNumber = (n: number) => `REQ-${n}`;
