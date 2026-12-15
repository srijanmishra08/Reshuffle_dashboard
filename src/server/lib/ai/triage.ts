import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { triageResultSchema, type TriageResult } from "@/lib/schemas/client-requests";

/**
 * Reads what a client wrote or said (Hindi, English or Hinglish) and turns it into a ticket for developers.
 * The interface lets tests use a fake; `getTriager()` returns the Claude one, or null when no key is set.
 */
export type TriageInput = {
  companyName: string;
  projectName: string | null;
  /** Modules (products) the client uses, to help place the problem. */
  modules: string[];
  typedText: string | null;
  transcript: string | null;
};

export type Triager = {
  model: string;
  triage(input: TriageInput): Promise<TriageResult>;
};

export const DEFAULT_TRIAGE_MODEL = "claude-opus-5-5";

/** Kept identical on every call so it can be cached; everything per-request goes in the user message. */
const SYSTEM_PROMPT = `You triage messages that clients of Reshuffle, a software studio in India, send about the software Reshuffle builds and maintains for them.

Clients write or speak in English, Hindi (Devanagari or romanised) or Hinglish, often informally, sometimes from a voice-note transcript with recognition errors. Read for what they actually need, not the literal words. A transcript may misspell product terms; infer the intended meaning from context.

Return one ticket:
- type: BUG (something that used to work or should work is broken), CHANGE (alter something that already exists: wording, layout, a rule, a field), FEATURE (something new that does not exist yet), MAINTENANCE (renewals, backups, data fixes, access, hosting, updates, performance), QUESTION (they need an answer, not a change), OTHER.
- priority: URGENT only when work or money is stopped right now (cannot log in, payments failing, site down, data lost); HIGH when a main flow is badly affected or there is a near deadline; NORMAL for most; LOW for nice-to-haves and cosmetic issues.
- language: en, hi, hinglish or other: the language the client used.
- title: at most 80 characters, in English, specific (what and where), no client name.
- summary: 2 to 5 sentences in English for a developer: what is wrong or wanted, where, who is affected, and anything the client said about when it started.
- affected_area: the screen, module or flow concerned, in English; empty string if unknown.
- steps_to_reproduce: for a BUG, the steps you can infer, otherwise an empty list. Do not invent steps the message does not support.
- expected_result: what the client expects to happen or to get; empty string if unclear.
- acceptance_criteria: 1 to 5 short checks that would show the request is done.
- client_acknowledgement: one or two warm sentences to the client, in the same language and script they used, confirming what you understood. Promise no dates or prices.
- english_translation: the client's message faithfully translated into plain English (copy it if already English).

If the message is empty, unclear or not about their software, use type OTHER, say so in the summary, and keep the acknowledgement a polite request for more detail.`;

function buildUserMessage(input: TriageInput): string {
  const lines = [
    `Client: ${input.companyName}`,
    `Project: ${input.projectName ?? "not given"}`,
    `Modules they use: ${input.modules.length ? input.modules.join(", ") : "not recorded"}`,
    "",
  ];
  if (input.typedText) lines.push("Typed message:", "<message>", input.typedText, "</message>", "");
  if (input.transcript) lines.push("Voice note transcript (automatic, may contain errors):", "<transcript>", input.transcript, "</transcript>");
  return lines.join("\n");
}

export function claudeTriager(apiKey: string, model = DEFAULT_TRIAGE_MODEL): Triager {
  const client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 });
  return {
    model,
    async triage(input) {
      const response = await client.beta.messages.parse({
        model,
        max_tokens: 4000,
        // Server-side refusal fallback: a declined request is retried on another model within the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium", format: betaZodOutputFormat(triageResultSchema) },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildUserMessage(input) }],
      });
      if (response.stop_reason === "refusal") throw new Error("The model declined to triage this message");
      if (response.stop_reason === "max_tokens") throw new Error("The triage answer was cut off");
      const parsed = triageResultSchema.safeParse(response.parsed_output);
      if (!parsed.success) throw new Error("The triage answer was not in the expected shape");
      return parsed.data;
    },
  };
}

/** The configured triager, or null when `ANTHROPIC_API_KEY` is not set (requests then wait for a person). */
export function getTriager(): Triager | null {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  return claudeTriager(key, process.env.AI_TRIAGE_MODEL || DEFAULT_TRIAGE_MODEL);
}

/** A short, safe error text for the team: SDK errors by kind, never the message content. */
export function describeTriageError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return "The AI key was refused (check ANTHROPIC_API_KEY)";
  if (error instanceof Anthropic.RateLimitError) return "The AI service is busy; try again in a minute";
  if (error instanceof Anthropic.BadRequestError) return "The AI service rejected the request";
  if (error instanceof Anthropic.APIConnectionError) return "Could not reach the AI service";
  if (error instanceof Anthropic.APIError) return `The AI service failed (${error.status ?? "no status"})`;
  if (error instanceof Error) return error.message.slice(0, 200);
  return "Triage failed";
}
