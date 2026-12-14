ALTER TABLE "ledger_entries" ADD COLUMN "event_id" text;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_ledger_org_event" ON "ledger_entries" USING btree ("org_id","event_id");--> statement-breakpoint
-- Book ticket income for signups already marked paid, so the ledger and the event agree from the first deploy.
-- Dated on the event day, or the signup day (India time) when the event has no date. Skips any already booked.
INSERT INTO "ledger_entries" ("id", "org_id", "kind", "entry_date", "amount_paise", "description", "event_id", "source_type", "source_id")
SELECT gen_random_uuid()::text, r."org_id", 'INCOME',
  coalesce(e."date", to_char((r."created_at" AT TIME ZONE 'UTC') + interval '330 minutes', 'YYYY-MM-DD')),
  e."ticket_price_paise", 'Ticket: ' || r."name", e."id", 'EVENT_TICKET', r."id"
FROM "event_registrations" r
JOIN "events" e ON e."id" = r."event_id" AND e."org_id" = r."org_id"
WHERE r."paid" AND e."ticket_price_paise" > 0
ON CONFLICT DO NOTHING;
