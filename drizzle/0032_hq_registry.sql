CREATE TABLE "hq_records" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"external_id" text NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"source_url" text,
	"department" text,
	"visibility" text DEFAULT 'OWNER_ONLY' NOT NULL,
	"evidence" text DEFAULT 'UNKNOWN' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hq_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "allowed_emails" ADD COLUMN "department" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_hq_org_source_id" ON "hq_records" USING btree ("org_id","source","external_id");--> statement-breakpoint
CREATE INDEX "idx_hq_org_visibility_department" ON "hq_records" USING btree ("org_id","visibility","department");--> statement-breakpoint
CREATE INDEX "idx_hq_org_kind" ON "hq_records" USING btree ("org_id","kind");