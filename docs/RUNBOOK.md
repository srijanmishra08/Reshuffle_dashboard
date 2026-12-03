# Runbook

Day-two tasks for whoever runs the dashboard. Facts here come from `handoff.md` and the code; anything marked **not verified** has not been tried against production. Last written 2026-12-03.

## Add or remove a person

- Sign-in is Google only, gated by the `allowed_emails` table. Admins manage it on `/access` (ADMIN only).
- Roles: staff `ADMIN`, `MANAGER`, `MEMBER`; limited staff `SALES` (four pages, own leads only); outside people `CLIENT` (`/portal`), `FREELANCER` (`/me`), `AGENCY` (`/agency`), each linked to one client, freelancer or agency record.
- Revoking is immediate: the allowlist and `active` flag are re-read from the database on every request.
- You cannot change your own access, or that of an email listed in `BOOTSTRAP_ADMIN_EMAILS`. To change a bootstrap admin, edit the env var in Vercel and redeploy.
- Send Invite on `/access` emails the sign-in link once Gmail is connected (Settings > Email).

## Rotate keys and secrets

Change values in the Vercel project settings (Production), then redeploy. Never paste them into chat, commits or logs.

| Secret | Effect of changing it |
|---|---|
| `BETTER_AUTH_SECRET` | Everyone is signed out. Safe. |
| `GOOGLE_CLIENT_SECRET` | Update in Google Cloud and Vercel together; sign-in and Gmail both use it. |
| `CRON_SECRET` | Vercel Cron picks up the new value on redeploy. |
| Database password / `SUPABASE_SECRET_KEY` | Reset in Supabase, then update `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_SECRET_KEY` on Vercel. `DIRECT_URL` must stay set: production deploys run migrations with it. |
| Invoice-software upload key | Admins make and revoke keys on Invoices > PDFs from invoice software. Revoke, make a new one, paste it once in the invoice software. |
| `APP_ENCRYPTION_KEY` | **Do not just replace it.** PAN and bank fields on `/people` and the Gmail refresh token are encrypted with it and become unreadable. Decrypt and re-encrypt first (no script exists; **not verified**). |

## Backups and restore

- There is no backup cron in the code (the Phase 10 `/api/cron/backup` idea was not built).
- Supabase's own backups for the Mumbai project are the safety net; check the plan's retention in the Supabase dashboard.
- To copy the database and storage to another project, use `scripts/copy-database.ts` (`--check`, `--copy`, `--verify`; see `handoff.md` section 13). It never changes the source.
- A full restore from backup has not been rehearsed. Do one into a scratch Supabase project before relying on it.

## New financial year

Nothing to do. Numbers are per financial year (April to March, India time). The first document issued on or after 1 April starts the new series at 1 and inherits the prefix and padding of the latest earlier series (`services/numbering.ts`).

Invoices saved from the invoice software use that software's own `PREFIX/YEAR/MONTH/NN` pattern, asked from `GET /api/ingest/next-number`; the dashboard's own numbering is separate (open question 1 in `handoff.md`).

## Fix a wrong invoice

- Issued invoices are never edited. Issue a credit note against it, then a new invoice.
- An admin can permanently delete an invoice only when it has no payment or credit note (`DELETE /api/invoices/[id]/permanent`, buttons on the list and invoice page). The number is not reused. Use this for test or mistaken uploads, not for real invoices given to clients.
- A PDF from the invoice software that the dashboard refused stays on Invoices > PDFs with the reason, and a Record as invoice button.

## Deploys and migrations

- Pushing to `main` deploys to production. Run `npm run lint`, `npx tsc --noEmit`, `npm test` and `npm run build` first; the GitHub `check` job currently fails for a setup reason.
- `npm run vercel-build` applies new files in `drizzle/` before `next build`. A failed migration fails the build and the old deployment stays live.
- Cron: `/api/cron/daily` (02:30 UTC, flags overdue invoices) and `/api/cron/mail` (03:00 UTC, scheduled follow-ups, retries, digest). Both need `CRON_SECRET`.

## Data hygiene

- The repo is public: no real client names, phone numbers, emails, amounts, GSTIN, PAN or bank details in code, seeds, tests or screenshots.
- Real data enters through the app, the Notion import (`scripts/import-notion.ts` on a CSV export kept outside the repo, `--dry-run` first) or the invoice software link, never through committed files.
