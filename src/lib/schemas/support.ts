import { z } from "zod";
import { ticketKindValues, ticketPriorityValues, ticketStatusValues } from "@/server/db/schema/support";

export const ticketKindLabels: Record<(typeof ticketKindValues)[number], string> = {
  BUG: "Bug / problem",
  CHANGE: "Change to existing",
  NEW_FEATURE: "New feature",
  MAINTENANCE: "Maintenance",
  QUESTION: "Question",
};

export const ticketPriorityLabels: Record<(typeof ticketPriorityValues)[number], string> = {
  LOW: "Low",
  NORMAL: "Normal",
  HIGH: "High",
  URGENT: "Urgent",
};

export const ticketStatusLabels: Record<(typeof ticketStatusValues)[number], string> = {
  NEW: "Received",
  IN_PROGRESS: "Being worked on",
  WAITING_CLIENT: "Waiting for you",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
};

export const ticketLanguageLabels: Record<string, string> = {
  ENGLISH: "English",
  HINDI: "Hindi",
  HINGLISH: "Hinglish",
  OTHER: "Other",
};

/** Open means the team still owes the client something. */
export const openTicketStatuses = ["NEW", "IN_PROGRESS", "WAITING_CLIENT"] as const;

export const MAX_MESSAGE = 5000;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 5 * 60;
/** What browsers record: Chrome and Firefox give webm/ogg, Safari gives mp4. */
export const audioMimeValues = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-m4a", "audio/aac"] as const;

const optionalId = z
  .string()
  .trim()
  .max(100)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

/** The fields a client sends with a request. The voice file itself travels next to them in the form. */
export const clientTicketSchema = z.object({
  /** Typed text, or the transcript of the voice note as the browser heard it (the client may correct it). */
  message: z.string().trim().max(MAX_MESSAGE, "Keep it under 5,000 characters").default(""),
  projectId: optionalId,
  audioSeconds: z.coerce.number().int().min(0).max(MAX_AUDIO_SECONDS).optional(),
});

export const clientReplySchema = z.object({
  body: z.string().trim().min(1, "Write a reply").max(MAX_MESSAGE),
});

export const ticketQuerySchema = z.object({
  status: z.enum(["OPEN", "ALL", ...ticketStatusValues]).default("OPEN"),
  kind: z.enum(ticketKindValues).optional(),
  companyId: z.string().trim().max(100).optional(),
  assigneeId: z.string().trim().max(100).optional(),
  q: z.string().trim().max(200).optional(),
});

export const ticketPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(MAX_MESSAGE),
    kind: z.enum(ticketKindValues),
    priority: z.enum(ticketPriorityValues),
    /** Resolving goes through its own call because it needs a note for the client. */
    status: z.enum(["NEW", "IN_PROGRESS", "WAITING_CLIENT", "CLOSED"]),
    assigneeId: optionalId,
    projectId: optionalId,
    /** The team may type or correct the transcript of a voice note, then re-run the analysis. */
    message: z.string().trim().max(MAX_MESSAGE),
  })
  .partial();

export const ticketUpdateSchema = z.object({
  body: z.string().trim().min(1, "Write something").max(MAX_MESSAGE),
  internal: z.boolean().default(false),
});

export const ticketResolveSchema = z.object({
  resolution: z.string().trim().min(3, "Tell the client what was done").max(MAX_MESSAGE),
  notify: z.boolean().default(true),
});
