# Runbook

Day-to-day operations for the ReShuffle dashboard. Written from `handoff.md` and the code; steps that need a human with Vercel, Supabase or Google access say so. Never paste secrets, client data or exports into the repo.

## Add or remove a user

1. Sign in as an ADMIN and open `/access`.
2. Add the person's Google email and pick a role: ADMIN, MANAGER, MEMBER, SALES (sales staff, own leads only), or an outside role (CLIENT, FREELANCER, AGENCY) linked to one record.
3. Once Gmail is connected (Settings, see `docs/INTEGRATIONS.md`), use Send invite; otherwise send them the sign-in link yourself.
4. To remove access, revoke the row on `/access`. The allowlist is re-checked on every request, so it takes effect immediately.

An admin cannot change their own access, nor that of an email in `BOOTSTRAP_ADMIN_EMAILS`. To change those, edit the variable on Vercel.

## Rotate keys and secrets

Set new values in the Vercel Production environment, then redeploy. Do not print or commit them.

| Secret | Notes |
|---|---|
| `BETTER_AUTH_SECRET` | Rotating signs everyone out. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Also used by Gmail sending; reconnect Gmail afterwards if sends fail. |
| `DATABASE_URL` / `DIRECT_URL` | Reset the database password in Supabase first. `DIRECT_URL` must stay set in Production because the build runs migrations with it. |
| `SUPABASE_SECRET_KEY` | Private file storage (uploaded PDFs). |
| `CRON_SECRET` | Protects `/api/cron/*`. |
| `APP_ENCRYPTION_KEY` | **Do not rotate casually.** PAN and bank fields are encrypted with it; changing it makes existing values unreadable until they are re-encrypted. |
| Invoice-software upload keys | Revoke and make a new one on Invoices, PDFs tab (admins). Paste the new key once per browser in the invoice software. |

## Back up and restore

A cron (`/api/cron/backup`, 03:30 UTC, protected by `CRON_SECRET`) saves a gzipped JSON copy of every table to the private Supabase bucket `database-backups` as `daily/YYYY-MM-DD.json.gz`, creating the bucket if needed, and deletes copies older than 30 days (`services/backup.ts`). Sign-in sessions, OAuth tokens and rate limits are left out. PAN and bank fields stay encrypted, so a restore also needs the same `APP_ENCRYPTION_KEY`. It needs `SUPABASE_URL` and `SUPABASE_SECRET_KEY` set on Vercel Production.

To restore: create a fresh Supabase project, apply the migrations (`npm run db:migrate`), download the file from the bucket, and call `restoreBackup(db, file)` from `src/server/services/backup.ts`. It refuses to run if any table already has rows. The round trip is covered by `backup.test.ts` on in-memory Postgres; a restore into a real throwaway project has **not** been done yet.

- Turn on Supabase backups for the project (paid tier gives daily backups; the free tier has no point-in-time recovery) and take a periodic `pg_dump` kept outside the repo.
- To copy the whole database and storage buckets to another project, use `scripts/copy-database.ts` (`--check`, `--copy`, `--verify`; details in `handoff.md` section 13). It never changes the source.
- A restore has not been tested. Test one into a throwaway Supabase project before relying on it, then record the result in the session log.

## Start a new financial year number series

Invoice numbers are consecutive per financial year (April to March), assigned only when an invoice is issued, inside the issuing transaction. The series rolls over by itself on the first issue after 1 April, carrying the prefix and padding. Nothing to do by hand. Numbers over 16 characters are refused.

Invoices from the invoice software use `PREFIX/YEAR/MONTH/NN`; the next number comes from `GET /api/ingest/next-number`.

## Fix a wrong invoice

- **Draft:** edit or delete it.
- **Issued:** never edit it. Cancel with a credit note on the invoice page, then issue a corrected invoice.
- **Recorded from the invoice software by mistake:** an admin can delete it permanently on Invoices, unless a payment or credit note exists. The number is not reused. The saved PDF returns to the PDFs tab.

## Deploys and migrations

- Pushing to `main` deploys to production. Run `npm run lint`, `npx tsc --noEmit`, `npm test` and `npm run build` first.
- New files under `drizzle/` run automatically in `npm run vercel-build`. A failed migration fails the build and the old deployment stays live.
- Never run migrations by hand against production from an automated session.
- Vercel function region is `bom1`, matching the Supabase project in Mumbai.

## When something is slow or down

1. Check Vercel runtime logs for `statement timeout` or connection errors.
2. Check the Supabase pooler is reachable. The client uses one shared connection pool per instance (`src/server/db/client.ts`); do not create clients per call.
3. If sign-in fails for one person, check their row on `/access` is active and the email matches the Google account.

## Still needs a human

CA sign-off on the sample invoice PDF and SAC codes, the real Notion CSV export and import run, GST confirmation, Vercel or Google settings changes, the two-week parallel run, and a tested restore.
