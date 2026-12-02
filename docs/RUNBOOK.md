# Runbook

Last written 2026-12-02 from the code and `handoff.md`. Items marked **(confirm)** have not been tried on production; a human should try them once and correct this page.

Never paste secrets, client data or database contents into a commit, issue or chat. The repo is public.

## Add or remove a person

1. Sign in as an ADMIN and open **Access** (`/access`).
2. Staff: add their Google email with a role (ADMIN, MANAGER, MEMBER, or SALES for sales staff who see only their own leads).
3. Outside people: add the email with the role CLIENT, FREELANCER or AGENCY and link it to one client, freelancer or agency record. They see only that record's portal.
4. Send the sign-in link with **Send invite** (needs Gmail connected, see `docs/INTEGRATIONS.md`) or share the app URL yourself.
5. To remove access, revoke the row. The allowlist is re-read on every request, so access ends at once. You cannot change your own access or that of a `BOOTSTRAP_ADMIN_EMAILS` admin; change that variable on Vercel instead.

## Rotate keys

Change values in Vercel (Project > Settings > Environment Variables, Production) and redeploy. Never commit them.

| Key | Effect and care |
|---|---|
| `BETTER_AUTH_SECRET` | Signs sessions. Changing it signs everyone out. |
| `GOOGLE_CLIENT_SECRET` | Sign-in and Gmail connection. Rotate in Google Cloud first, then paste the new value. |
| `CRON_SECRET` | Must match what Vercel Cron sends; set it once and redeploy. |
| `SUPABASE_SECRET_KEY` | Storage access (uploaded PDFs). Rotate in Supabase, update, redeploy. |
| Database password | Reset in Supabase, then update both `DATABASE_URL` and `DIRECT_URL` (percent-encode special characters). `DIRECT_URL` must stay set in Production because every deploy runs migrations with it. |
| `APP_ENCRYPTION_KEY` | **Do not change casually.** PAN and bank fields and the Gmail refresh token are encrypted with it. Changing it makes them unreadable. There is no re-encryption tool yet. |
| Invoice-software upload key | Admins make and revoke these on Invoices > PDFs from invoice software. Revoke the old key, make a new one, paste it once into the invoice software in each browser. |

## Back up and restore

The dashboard has no backup job of its own yet (the `/api/cron/backup` idea in `development-plan.md` Phase 10 is not built).

- **Supabase backups:** check the plan's backup setting in the Supabase dashboard. The free tier has no point-in-time recovery **(confirm which plan is in use)**.
- **Copy to another project:** `scripts/copy-database.ts` copies every table and storage bucket to a second Supabase project and verifies it by row count, md5 and byte-for-byte file comparison. `handoff.md` section 13 has the commands. It reads the source and never changes it, so it doubles as an off-platform backup and as the way to restore into a fresh project.
- **Restore test:** not yet done. Run `--check`, `--copy` and `--verify` into a throwaway project once and record the date in `handoff.md`.

## Start a new financial year number series

Nothing to do. Invoice numbers are consecutive per financial year (April to March) and the series rolls over by itself at the first issue after 1 April; prefix and padding carry over. Numbers are assigned only when an invoice is issued, inside a transaction, and are at most 16 characters.

Invoices created in the invoice software use the `PREFIX/YEAR/MONTH/NN` pattern; the next number comes from `GET /api/ingest/next-number`, which counts only invoices the dashboard accepted. Keep one person issuing at a time.

## Fix a wrong invoice

Issued invoices are legal documents and are never edited.

1. Open the invoice and create a **credit note** for the wrong amount (full or partial).
2. Issue the corrected invoice as a new invoice.
3. An invoice that was never sent to a client and has no payment or credit note can be deleted permanently by an admin from the invoice page. The number is not reused. Ask the CA before using this on anything a client has seen.

## Apply a migration

New files under `drizzle/` run automatically on every production deploy (`npm run vercel-build`). A failed migration fails the build and the old deployment stays live. Read the generated SQL before committing it, and say in the commit if it is destructive. Branch previews never migrate.

## When something is slow or down

1. Vercel logs: look for `statement timeout` or hanging requests. A past cause was a database client created per call; `getDb()` must stay one shared client with `max_pipeline: 1` behind the Supabase pooler.
2. Function region should match the database (Mumbai, `bom1`).
3. Gmail not sending: Settings > Email shows whether Google revoked the token; reconnect it.
4. Overdue job or mail digest not running: confirm `CRON_SECRET` is set on Vercel Production.
