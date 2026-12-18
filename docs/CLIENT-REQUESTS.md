# Client requests: text and voice notes to tickets

Status: plan written 2026-12-18 (scheduled run). See the Slices table for what is built.

## What it is

A client signs in to their portal and sees one box: a text bar and a voice button. They type or say what they
want, in Hindi, English or Hinglish. Each message becomes a **request** (a ticket) on the dashboard:

1. **Client** types or records a note in the portal (`/portal/requests`).
2. **AI triage** (Claude) reads the text or the voice transcript, works out what the client means and files
   it as one of: **Bug** (something is broken), **Change** (an add-on to something that exists),
   **New feature**, **Maintenance**, or **Question**. It writes an English title and summary, sets a
   priority, records the language and lists anything the team should ask back.
3. **Dashboard** lists every request on `/requests` (Delivery department). The team checks the triage,
   corrects it if needed and assigns it to a team member or a freelancer. "Send to task board" also
   puts it on the client's project task board.
4. **Developer** (a team member on `/requests`, or a freelancer on `/me`) works on it, then marks it
   resolved with a note for the client.
5. **Client** sees the update in the portal (and by email when Gmail is connected), and either confirms
   it is fixed (closed) or says it is still a problem (reopened).

```
client (portal) --text/voice--> NEW --AI triage--> TRIAGED --assign--> ASSIGNED
   --> IN_PROGRESS --> RESOLVED --client confirms--> CLOSED
                          \--client: still a problem--> back to ASSIGNED (reopened)
   the team can also mark DECLINED, with a reason the client sees
```

## Decisions

- **One table plus a timeline.** `client_requests` holds the ticket; `client_request_events` holds every
  status change, assignment and message. The client sees the events not marked internal.
- **Reference numbers.** Each request gets `REQ-<n>` per organisation, so a client and a developer can
  talk about "REQ-12".
- **Claude for understanding.** `src/server/lib/ai/classify.ts` calls the Anthropic SDK
  (`messages.parse` with a Zod output schema, model `claude-opus-5-5` unless `AI_MODEL` says otherwise,
  low effort because this is classification). Without `ANTHROPIC_API_KEY`, or when the call fails or is
  declined, a keyword classifier (English, romanised Hindi and Devanagari words) files it instead and
  the request is marked "not checked by AI" so the team knows to read it. The team can re-run triage.
- **Voice.** The portal records with the browser (`MediaRecorder`) and, where the browser supports it
  (Chrome, Edge, Android), writes a live transcript with the Web Speech API in `hi-IN`, which handles
  Hindi, English and mixed speech. Claude's API does not take audio, so the server does not transcribe.
  The audio file is always stored (private bucket `client-voice-notes`, at most 5 minutes and 4 MB, under the 4.5 MB request limit on Vercel) and the team can play
  it, type or correct the transcript, then re-run triage. A server-side speech-to-text provider can be
  added later without changing the rest.
- **Who is the dev team.** Any staff member (ADMIN, MANAGER, MEMBER) and any freelancer. A freelancer
  only sees requests assigned to them, and never the client's contact details.
- **Client updates.** Every client-visible event shows in the portal straight away. When Gmail is
  connected, the person who sent the request also gets an email when it is resolved or declined and when
  the team replies (mail kind `REQUEST_UPDATE`, one email per event).
- **Limits.** 20 requests per client sign-in per hour; text up to 4,000 characters.

## Slices

| # | Slice | State |
|---|---|---|
| 1 | Schema (`client_requests`, `client_request_events`, migration `0032`), Zod schemas, state machine | Built |
| 2 | AI triage (Claude + keyword fallback), service layer, tests with a fake classifier | Built |
| 3 | API: client portal routes, staff routes, freelancer routes, audio upload and playback | Built |
| 4 | Client portal page: text bar, voice button, list of requests with their timeline, confirm or reopen | Built |
| 5 | Staff `/requests` inbox and detail (assign, send to task board, resolve), freelancer section on `/me`, email to client, bell notice | Built |
| 6 | Server-side speech-to-text provider (optional), response-time targets, WhatsApp intake | Not built |

## Setup

- `ANTHROPIC_API_KEY` on Vercel (Production) turns on AI triage. Optional `AI_MODEL` overrides the model.
- The `client-voice-notes` bucket is created on the first voice upload if it does not exist.
- Migration `0032` runs on the production deploy like every other migration.
