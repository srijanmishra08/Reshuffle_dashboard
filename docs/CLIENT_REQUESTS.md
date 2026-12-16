# Client requests: text and voice notes from clients, triaged by AI

**Status:** steps 1 to 7 built on 2026-12-16 (scheduled run) on branch `claude/modest-gauss-pjh7or`, not yet merged. Step 8 is the backlog. Not yet tried in a browser (sign-in is Google only) or against the live Claude and speech-to-text APIs; the service, routes and adapters are covered by tests with fakes.

## What it is

A client signed in to `/portal` sees one box: a text bar and a voice bar. They type, or record a voice
note in Hindi, English or Hinglish, and press Send. That is all the client has to do.

Each note becomes a **client request** (a ticket) in the dashboard:

1. The voice note is stored privately and transcribed (speech to text).
2. Claude reads the text or transcript and works out what the client means: a **bug** (something broken),
   a **change** to something that exists (add-on / update), a **new feature**, **maintenance**
   (content, data, access, renewals), or a **question**. It writes an English title and summary, picks a
   priority, notes where in the app and the steps to reproduce if it is a bug, and writes a short
   acknowledgement back to the client in the client's own language.
3. The request shows up for the team on **Delivery > Client requests** (`/requests`) and on the bell.
4. The team checks the AI's reading (every field can be corrected), assigns a developer (team member or
   freelancer) and, if there is a project, turns it into a task on that project's board so the developer
   sees it with their other work (`/me` for freelancers).
5. When the work is done the team marks it **Resolved** with a note to the client.
6. The client sees every visible update on `/portal/requests` (and the open ones on `/portal`), gets an
   email when it is resolved (if Gmail is connected), and can reply. A reply to a resolved request
   reopens it.

```
client (portal)          dashboard (team)                         developer
text / voice ──► request NEW ──► AI reads it ──► team checks, assigns ──► task on project board
                                                                          │
client sees update ◄── RESOLVED + note ◄── team marks resolved ◄─────────┘
client replies ───► reopened (back to the team)
```

## Decisions

| Question | Decision | Why |
|---|---|---|
| Understanding the text | Claude through the official SDK (`@anthropic-ai/sdk`, structured output from a Zod schema), model `claude-opus-5-5` at low effort. Override with `AI_MODEL`. | One call per request; strong at Hindi, Devanagari, romanised Hinglish and code-mixed text. Structured output gives a fixed shape the service can trust. |
| Speech to text | Any OpenAI-compatible `/audio/transcriptions` endpoint: OpenAI (`gpt-4o-transcribe`, the default) or Groq (`whisper-large-v3`, cheaper) by setting `TRANSCRIBE_BASE_URL` and `TRANSCRIBE_MODEL`. | Claude does not take audio. These accept 25 MB files and Hindi. A prompt hint asks for Hinglish in Latin script as spoken. |
| No keys set | Still works. Voice notes are saved and playable; text is classified by a keyword reader (English, Devanagari and romanised Hindi words) and marked "read by keywords, please check". | Usable on day one; the keys only make it better. |
| When AI runs | Right after the request is saved, in the background (`after()` from `next/server`), so the client is not kept waiting. The team can press Run AI again, and the daily cron retries up to 5 requests stuck in Pending or Failed. Timeouts are 25 s per call so everything fits in a 60 s function. | Vercel functions end after the response; `after()` keeps the work going without a worker. |
| Client's words are untrusted | They go to Claude inside a tagged block marked as data; the output is a fixed schema; a person reviews every request before work starts. | Prompt injection can at most mislabel a ticket. |
| Refusals and errors | If Claude declines (`stop_reason: refusal`) or the call fails, the keyword reader fills in and `ai_error` says why. Server-side model fallbacks (a beta) are not used, because the keyword reader already covers it. | The client's note is never lost. |
| Where tickets live | New tables `client_requests` and `client_request_updates` (migration `0032`, RLS on), linked to the client company and optionally a project and a project task. | A ticket comes from the client and needs a client-visible thread; a task is made from it when work starts. |
| Numbering | `REQ-<n>`, one series per organisation. | Easy to say on a call. |
| Audio storage | Private Supabase bucket `client-requests`, path `<org>/<request id>.<ext>`, up to 10 MB. Played back only through a staff route or the client's own portal route. | Same storage as the invoice PDFs. |
| Who sees what | Client: only their own company's requests and non-internal updates; never the assignee, AI confidence or internal notes. Team (ADMIN, MANAGER, MEMBER): everything. SALES: no access. | Same rules as the rest of the portal. |
| Notifying the client | The portal thread always; an email through the Gmail outbox (`kind` `REQUEST_UPDATE`) when the request is resolved or the team writes to the client, only if Gmail is connected. | Gmail is already built; no new provider. |

## Statuses

`NEW` → `ACKNOWLEDGED` → `IN_PROGRESS` → `RESOLVED` → `CLOSED`, plus `WONT_DO`. A client reply to `RESOLVED`
or `WONT_DO` moves it back to `ACKNOWLEDGED` (logged as reopened). Rules in `src/lib/schemas/client-requests.ts` (`canTransition`).

## Build steps

1. **Schema**: `client_requests`, `client_request_updates`, migration `0032`.
2. **AI library**: `src/server/lib/ai/` with `classify.ts` (Claude), `keywords.ts` (fallback) and `transcribe.ts`
   (OpenAI-compatible), with fakes for tests.
3. **Service**: `src/server/services/client-requests.ts`: create (client), analyse, list and get (team and client
   views), edit, assign, make a task, change status, resolve, notes, client reply. PGlite tests.
4. **API**: `GET/POST /api/portal/client/requests`, `GET /api/portal/client/requests/[id]/audio`,
   `POST /api/portal/client/requests/[id]/reply`; `GET /api/client-requests`, `GET/PATCH /api/client-requests/[id]`,
   `POST .../status`, `.../comment`, `.../task`, `.../analyse`, `GET .../audio`.
5. **Client portal UI**: text and voice composer (MediaRecorder; Chrome, Safari, Android), `/portal/requests`
   list and thread, open requests on `/portal`.
6. **Team UI**: `/requests` under Delivery: filters, detail with audio player, transcript, AI reading, edit,
   assign, make task, status, notes.
7. **Notifications**: bell notice for new requests, email to the client on resolve and on a team reply.
8. **Next (not built)**: WhatsApp voice notes into the same queue; freelancers resolving from `/me`; resolving a
   request when its linked task is completed; AI-drafted replies for the team; requests on the client page hub
   and in search; response-time targets per priority.

## Setup

Optional environment variables (Vercel, server side only):

```
ANTHROPIC_API_KEY=            # Claude: understands the text. Without it a keyword reader is used.
# AI_MODEL=claude-opus-5-5
TRANSCRIBE_API_KEY=           # speech to text. Without it voice notes are kept but not transcribed.
# TRANSCRIBE_BASE_URL=https://api.openai.com/v1      (Groq: https://api.groq.com/openai/v1)
# TRANSCRIBE_MODEL=gpt-4o-transcribe                 (Groq: whisper-large-v3)
```

Voice notes go to a private Supabase storage bucket named `client-requests`. The first upload creates it (private) if it does not exist; you can also create it by hand (Storage > New bucket, not public).

Migration `0032` runs on the next production deploy (`npm run vercel-build`).
