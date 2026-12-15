# Client requests (text and voice): plan

Clients tell Reshuffle what they need in their own words: typed, or as a voice note, in Hindi, English or Hinglish.
The dashboard turns each message into a ticket, the team works it, and the client is told when it is done.

## The loop

1. **Client** opens `/portal` and sees one box: a text bar and a microphone button. They type, or record a voice
   note (up to 3 minutes), optionally pick the project it is about, and press Send.
2. **Dashboard** saves the request at once (status `NEW`), stores the audio in private storage, and then:
   - turns speech into text (`TRANSCRIBE_*`: any OpenAI-compatible `/audio/transcriptions` endpoint, such as
     Whisper). What the client's browser heard (Chrome's speech recognition, set to Hindi/English India) is sent along
     and used when no service is set up or it fails;
   - asks Claude (`ANTHROPIC_API_KEY`, model `AI_TRIAGE_MODEL`, default `claude-opus-5-5`) to read the message and
     return a ticket: type (bug, change to something that exists, new feature, maintenance, question), priority, a
     short English title, a summary for developers, steps to reproduce, acceptance criteria, the affected area, the
     language the client used, and a short acknowledgement to the client in that language.
   - If either service is not configured or fails, the request is still saved and shown to the team as "Needs triage".
3. **Team** sees new requests on `/requests` (Delivery), in the notification bell, and in an email to the company
   mailbox when Gmail is connected. They correct the type or priority, assign a team member, and can turn the request
   into a task on the project's board, optionally assigned to a freelancer (who then sees it on `/me`).
4. **Team** moves it to Acknowledged, In progress, then Resolved (or Declined), writing a note to the client. Notes can
   be internal (never shown to the client).
5. **Client** sees every public update and the resolution on `/portal`, and gets an email when the status changes
   (Gmail connected). If the fix is not right they reply with "Still not fixed" and the request reopens.

## Phases

| Phase | What | State |
|---|---|---|
| 1 | Tables `client_requests`, `client_request_updates` (migration `0032`); services; AI triage with Claude; speech-to-text adapter; client API (send text or voice, list, reply or reopen, play own audio); team API (list, detail, change status, type, priority and assignee, notes, re-run triage, create a task, play audio); `/portal` composer and request list; `/requests` desk; bell notice; emails to the client and the company mailbox | Built 2026-12-15 |
| 2 | Finishing the linked task (`COMPLETED`) offers to resolve the request; request counts on the Overview, the Delivery page and the client page; search finds requests | Next |
| 3 | Freelancer and agency portals show the request behind their task; WhatsApp intake (needs a WhatsApp Business provider) | Later |

## Settings

| Variable | Needed for | Default |
|---|---|---|
| `ANTHROPIC_API_KEY` | AI triage | none: requests stay "Needs triage" |
| `AI_TRIAGE_MODEL` | Model used for triage | `claude-opus-5-5` |
| `TRANSCRIBE_API_URL` | Speech-to-text endpoint (OpenAI-compatible, full URL ending in `/audio/transcriptions`) | none: browser transcript or audio only |
| `TRANSCRIBE_API_KEY` | Bearer key for that endpoint | |
| `TRANSCRIBE_MODEL` | Model name sent to it | `whisper-1` |
| `VOICE_NOTES_BUCKET` | Supabase storage bucket for audio (private; created on first use) | `client-voice-notes` |

The triage call turns on Claude's server-side refusal fallback (`fallbacks: "default"`): if the model declines, the
same call is retried on another model instead of failing. Remove `fallbacks` and the beta flag in
`src/server/lib/ai/triage.ts` to turn it off.

## Privacy

Voice notes and messages are client data. Audio lives in a private bucket and is served only to people of the client
who sent it and to staff. Message text is not written to logs. Messages go to Anthropic for triage and audio to the
configured speech-to-text provider; say so in the privacy policy (`/privacy`) before setting the keys.
