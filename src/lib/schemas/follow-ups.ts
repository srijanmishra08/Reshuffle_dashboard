import { z } from "zod";

const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);

export const followUpTypeValues = ["CALL", "MEETING", "EMAIL", "WHATSAPP"] as const;

/** One entry on the follow-up desk: what happened, when to follow up next and, optionally, an email to the client. */
export const followUpInputSchema = z.object({
  dealId: text(100, "Choose a lead"),
  contactId: z.string().trim().min(1).max(100).optional(),
  type: z.enum(followUpTypeValues),
  note: text(5000, "Write what happened"),
  /** A date sets the next follow-up, null clears it, leaving it out keeps it. */
  nextDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").nullable().optional(),
  email: z
    .object({
      when: z.enum(["NOW", "ON_DATE"]),
      to: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
      subject: text(200, "Add a subject"),
      body: text(10_000, "Write a message"),
    })
    .optional(),
  idempotencyKey: z.string().trim().min(8, "Missing request key").max(100),
});
export type FollowUpInput = z.infer<typeof followUpInputSchema>;
