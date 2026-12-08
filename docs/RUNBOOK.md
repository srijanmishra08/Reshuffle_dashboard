# Runbook

Everyday operations for the ReShuffle Dashboard. It covers the tasks named in `development-plan.md`, Phase 10. Nothing here needs code changes. No real names, emails or keys belong in this file: the repo is public.

## Add or remove a person

1. An ADMIN opens `/access`.
2. Add the email and pick a role: Admin, Manager, Member, Sales staff, or an outside role (Client, Freelancer, Agency). Outside roles are linked to one client, freelancer or agency record and only see that record.
3. Sign-in is Google only. The allowlist is re-checked on every request, so removing a row or marking it inactive ends access at once.
4. If Gmail is connected (Settings), use Send invite on `/access`. Otherwise send the sign-in link yourself.
5. Admins listed in `BOOTSTRAP_ADMIN_EMAILS` (Vercel environment variable) cannot be changed from `/access`. Change that variable to add or remove one, then redeploy.

## Rotate keys

| Key | Where it is set | How to rotate |
|---|---|---|
| Invoice-software upload key | `/invoices`, tab PDFs from invoice software | Make a new key, paste it once in the invoice software in each browser, then revoke the old one. |
| `CRON_SECRET` | Vercel production env | Change it, redeploy. Vercel Cron sends the new value on the next run. |
| `BETTER_AUTH_SECRET` | Vercel production env | Change it, redeploy. Everyone has to sign in again. |
| Database password and Supabase secret key | Supabase, then Vercel (`DATABASE_URL`, `DIRECT_URL`, `SUPABASE_SECRET_KEY`) | Reset in Supabase, update all three in Vercel, redeploy. Keep `DIRECT_URL` set: production migrations use it. |
| Gmail connection | Settings, Connect Gmail | Disconnect, then connect again. |
| `APP_ENCRYPTION_KEY` | Vercel production env | Do not change it casually. PAN and bank details on `/people` are encrypted with it, so a new key cannot read old rows. Re-enter those fields, or write a re-encryption script first. |

Never print or commit a secret. `.env*` is ignored by git.

## Backups and restore

- The database is Supabase Postgres (Mumbai). Use Supabase's own backups for the project, and take a `pg_dump` off-platform now and then.
- The in-app backup cron (`/api/cron/backup` to Blob, 30 days) from the plan is not built yet.
- Moving to another project or region is documented in `handoff.md` section 13 (`scripts/copy-database.ts`: `--check`, `--copy`, `--verify`). It never changes the old database, so the old project stays as the rollback.
- Test one restore into a separate, empty Supabase project before relying on a backup. Never test against production.

## Start a new financial year series

Nothing to do. Invoice numbers are consecutive per financial year (April to March), assigned only at issue inside a transaction, and the prefix and padding carry over on rollover. The invoice software gets its next number from `GET /api/ingest/next-number`, which counts only invoices the dashboard accepted.

## Fix a wrong invoice

- **Draft:** edit it.
- **Issued:** it is a legal document and is never edited. Cancel it with a credit note, then issue a new invoice. The cancelled number stays used.
- **Uploaded PDF recorded wrongly (admin only):** delete the dashboard invoice with Delete on the invoice page. This is refused when a payment or credit note exists. The PDF returns to the PDFs tab and can be recorded again.
- Have the CA check the first PDF and the tax rules (open question 2 in `handoff.md`).

## Daily jobs

| Job | When (UTC) | What it does |
|---|---|---|
| `/api/cron/daily` | 02:30 | Marks overdue invoices. |
| `/api/cron/mail` | 03:00 | Sends scheduled follow-up emails, retries failed mail, emails each team member their follow-up digest, and emails admins and managers a list of unpaid invoices past their due date. Nothing is sent to clients. |

Both need `CRON_SECRET` set. The mail job also needs Gmail connected. Failed or dead messages show in the outbox on Settings.

## Deploy and migrations

Pushing to `main` deploys to production. `npm run vercel-build` applies new files under `drizzle/` before the build, using `DIRECT_URL`. A failed migration fails the build and the old deployment stays live. Run lint, `npx tsc --noEmit`, `npm test` and `npm run build` first.
