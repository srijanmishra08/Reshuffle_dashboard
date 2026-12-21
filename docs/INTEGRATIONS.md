# Integrations

Last checked against the code on 2026-11-19.

## Built: the invoice software

The standalone invoice site (`reshuffle-invoice`, static HTML) talks to the dashboard through two public, key-protected endpoints (`/api/ingest` is a public path; the key is the credential):

- `POST /api/ingest/documents`: the site uploads each invoice or work order PDF after the normal download. The dashboard stores the file privately, records its details, and for an invoice also records it as a dashboard invoice (creating the client if it is new). Only `INVOICE` and `WORK_ORDER` PDFs up to 8 MB that start with `%PDF-` are accepted.
- `GET /api/ingest/next-number?prefix=RESHUFFLE&year=2026&month=5`: returns the next invoice number in the pattern `PREFIX/YEAR/MONTH/NN`, one more than the highest number among invoices the dashboard accepted that month.

Security rules: upload-only bearer keys stored as SHA-256 hashes, made and revoked by admins on Invoices > PDFs from invoice software; browsers allowed only from `INGEST_ALLOWED_ORIGINS` (default the invoice site); rate limits per address and per key. Code: `src/app/api/ingest/*`, `services/ingest.ts`, `lib/public-paths.ts`.

## Built: scheduled work

Vercel Cron calls `/api/cron/daily` (protected by `CRON_SECRET`) every day at 02:30 UTC. It flags open invoices past their due date.

## Built: email through Gmail

Follow-up emails (Follow-ups page, Due follow-ups panel, client contacts), lead outreach (Stage board), portal invitations (Access page, admin only), scope links (scope editor, after creating the share link) and a daily follow-up digest all send from one connected Gmail account.

- **Connect once:** an admin opens Settings > Email (Gmail) > Connect Gmail. This is a separate Google consent from sign-in and asks only for `gmail.send`. The refresh token is encrypted with `APP_ENCRYPTION_KEY` and stored in `mail_connections`. If Google revokes it, the card says so and the outbox stops trying.
- **Outbox:** every message is a row in `outbound_messages` with a per-message `idempotency_key` (repeating a key returns the first message, never a second email), attempts, and the Gmail message and thread ids. A transient failure (5xx, 429, network) retries with backoff and goes `DEAD` after 5 attempts; a permanent one (bad address, revoked access) goes `DEAD` at once. The Settings card lists recent mail and failures.
- **Scheduled follow-ups:** on the Follow-ups page an email can wait for the lead's next follow-up date. It is a `QUEUED` outbox row (one waiting per lead) that the mail cron sends that morning (about 8:30 am IST). It becomes `CANCELLED` if the date moves or is cleared, the lead is reassigned, accepted or lost; the lead is checked again just before sending.
- **Cron:** `/api/cron/mail` (03:00 UTC, `CRON_SECRET`) sends due scheduled follow-ups, retries due messages and sends each team member one digest of their follow-ups due today or overdue. Vercel Cron runs it once a day, so a failed message is retried at the next run unless something else sends it first.
- **Logging:** each send is logged with `logActivity` (`mail.sent`, `mail.failed`, `mail.dead`); follow-ups, outreach and scope links also add an `EMAIL` interaction to the client.
- **Code:** `src/app/api/mail/*`, `src/app/api/cron/mail`, `services/outbound-mail.ts`, `services/mail-connection.ts`, `src/server/lib/mail/` (Gmail provider, MIME, OAuth). Tests inject a fake `MailProvider`, so none of them reach Google.
- **One-time setup outside the code:** in Google Cloud enable the Gmail API, add the `gmail.send` scope to the OAuth consent screen, and add `https://<your-domain>/api/mail/callback` as an authorized redirect URI. A mailbox on a Google Workspace domain avoids the "unverified app" warning that a plain Gmail account sees until the app is verified.

## Built: WhatsApp click-to-chat

The Follow-ups page opens `wa.me` with the contact's number and a message already typed, and logs a WhatsApp touch on the lead. The person presses send in WhatsApp; the dashboard cannot know whether they did. A bare 10-digit number is treated as Indian (`src/lib/whatsapp.ts`). No Meta account or key is needed.

## Built: file storage

Private files go to Supabase Storage through `src/server/lib/storage.ts` (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`). Nothing is public; files are served only through authenticated routes.

## Built: AI triage of client requests (Claude API)

Clients send requests from the Support page of their portal (`/portal/support`): a text bar and a voice bar. `src/server/lib/ai/ticket-triage.ts` sends the text, or the voice note's transcript, to the Claude API through the Anthropic SDK (`@anthropic-ai/sdk`, structured output, model `claude-opus-5-5` at low effort, 25 s timeout) and gets back the language (English, Hindi, Hinglish), the kind (bug, change, new feature, maintenance, question), a priority and an English title and summary for the developer. The client's own words are always kept beside it.

- Set `ANTHROPIC_API_KEY` on Vercel (Production). `TICKET_AI_MODEL` overrides the model. No key, a timeout, an error or a refusal all fall back to keyword rules (marked "sorted by keyword rules" on `/support`); nothing is lost and "Analyse again" re-runs it.
- Voice notes are recorded in the browser (`MediaRecorder`, webm or mp4, up to 5 minutes and 10 MB) and stored privately in the Supabase Storage bucket `client-voice-notes` (created on first upload). The transcript comes from the browser's own speech recognition (`hi-IN` for Hindi and Hinglish, `en-IN` for English; Chrome, Edge and Safari), and the client can correct it before sending. Firefox has no speech recognition: the voice note is still saved, marked "no transcript yet", and the team types the transcript and presses "Save transcript and analyse". The Claude API does not take audio, so there is no server-side transcription; adding one (for example a Hindi-capable speech-to-text API) is a candidate below.
- Each analysis sends the client's message text, the client's company name and the project name to Anthropic. No contact details, money or files are sent.

## Not built (candidates, in priority order)

1. Overdue-invoice reminders by email (the mail outbox exists; nothing queues them yet).
2. Automatic WhatsApp messages (WhatsApp Business Cloud API: needs a verified Meta business, a number, a token and approved message templates).
3. Social publishing and analytics APIs.
4. Accounting sync (Tally or Zoho Books).
5. Calendar sync for meetings, events and follow-ups.
6. Dev lifecycle integrations (issue tracker, deployment events).
7. Server-side speech-to-text for voice notes the browser could not transcribe (Firefox), so they are analysed without a person typing the transcript.

## Rules for any new integration

- Idempotent operations keyed by an external id.
- Retry with backoff; dead-letter after repeated failures.
- A `logActivity` entry for each sync action.
- Secrets only in Vercel environment variables, never in the repo (the repo is public).
- Vercel has no long-running process: use Cron routes, not workers.
