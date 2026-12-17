# Client requests: text and voice notes to tickets

**Status (2026-12-17):** slice 1 built (see "Slices" below). Adds migration `0032`; it runs automatically on the production deploy.

## What it does

A client signed in to `/portal` sees one box with two ways to talk to Reshuffle:

1. **Text bar**: type what you want, in Hindi, English or Hinglish.
2. **Voice bar**: press the mic, speak, press stop. The browser records the audio and, where it can, writes down what was said while you speak (the browser's own speech recognition, Hindi `hi-IN` or Indian English `en-IN`). The client can correct the words before sending.

Each message becomes a **request** (a ticket). The dashboard asks Claude to read it and fill in:

| Field | Meaning |
|---|---|
| Type | `BUG` (something is broken), `CHANGE` (change to something that exists, the "feature update"), `FEATURE` (new feature development), `MAINTENANCE` (upkeep: renewals, backups, content updates, access), `QUESTION` (not work, needs an answer) |
| Title | A short English title |
| Summary | What the client wants, in clear English, so a developer who does not read Hindi can act on it |
| Priority | `LOW`, `MEDIUM`, `HIGH`, `URGENT`, from what the client says about impact |
| Language | `en`, `hi` or `hinglish` |
| Steps / acceptance | For a bug, steps to reproduce if the client gave them; for work, what "done" looks like |
| Reply to client | A one-line acknowledgement in the client's own language, shown back to them |

The client's original words and audio are always kept; the AI result never replaces them.

## Flow

```
client portal (text / voice)
   -> POST /api/portal/client/requests      saves the request (status NEW), stores audio privately
   -> triage (Claude)                       fills type, title, summary, priority; on failure the request is still saved
   -> team: Delivery > Client requests      list with filters (status, type), "new requests" notice on the bell
   -> team assigns a developer, optionally  "Send to task board" makes a task on the client's project board
   -> developer works, adds notes           internal notes stay with the team; public notes are shown to the client
   -> Resolve with a note for the client    status RESOLVED, client sees the note on /portal; email if Gmail is connected
   -> client confirms or reopens            CLOSED, or back to IN_PROGRESS with their comment
```

Statuses: `NEW` -> `TRIAGED` -> `IN_PROGRESS` -> `RESOLVED` -> `CLOSED`, plus `WONT_DO` (with a reason the client sees). A resolved or won't-do request can be reopened by the client.

## Design decisions

- **Speech to text in the browser.** Claude reads text and images, not audio, so the voice note is written down by the browser while recording (Web Speech API, free, no extra provider). Browsers without it (Firefox) still record and send the audio; the team listens to it and the request is triaged from whatever text the client typed. A server-side transcription provider can be added later behind the same `transcript` field.
- **Model:** `claude-opus-5-5` with structured output (a Zod schema), effort `medium`, server-side refusal fallback on. One call per request, made when it is submitted, with a short timeout. No key (`ANTHROPIC_API_KEY` unset) or an error means a simple keyword guess fills the type and the request is marked "AI not run" so the team can re-run it.
- **Audio** is stored in the private Supabase bucket `client-requests` (created on first upload), at most 4 MB and 5 minutes per note (Vercel takes request bodies up to about 4.5 MB), `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg` or `audio/wav`. Only the team can play it back.
- **Who sees what:** a client sees only requests of their own company and only public notes. Team roles (ADMIN, MANAGER, MEMBER) see all requests of the organisation. A read-only preview of a client account cannot submit.
- **The client's words go to Claude as data**, wrapped in tags, with an instruction that they are a message to classify, not instructions.
- **Repo is public:** no real client text in tests or fixtures.

## Data

- `client_requests`: org, company, optional project, who sent it, channel (`TEXT`/`VOICE`), body (typed text), transcript, audio path / type / seconds, AI fields (type, title, summary, priority, language, details, reply, `ai_status` `PENDING`/`DONE`/`FAILED`/`SKIPPED`, model, error), status, assignee (a team user), linked project task, resolution note, resolved/closed times, `client_seen_at` and `client_updated_at` (for the "new update" badge).
- `client_request_events`: the timeline: created, triaged, status changes, assignments, notes (`public` or internal), resolution, reopen.

## Setup

- `ANTHROPIC_API_KEY` on Vercel (Production) turns the AI reading on. Without it everything works and the type is guessed from keywords.
- `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (already set) for the audio.

## Slices

1. **Built:** schema and migration, triage service (Claude plus keyword fallback), client API and portal box (text + voice, list of own requests with status and replies, confirm or reopen), team API and page `/requests` (filters, detail with audio, assign, status, notes, re-run AI, send to task board, resolve), bell notice for new requests, email to the client on resolve when Gmail is connected.
2. **Next:** close the loop with the task board (moving the linked task to Completed offers to resolve the request), per-client request history on the client page and the Delivery landing page, response-time targets by priority.
3. **Later:** server-side transcription for browsers without speech recognition, WhatsApp intake (needs a WhatsApp Business API account), attachments (screenshots) on a request, Claude reading screenshots.
