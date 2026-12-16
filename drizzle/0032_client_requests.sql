CREATE TABLE "client_request_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"request_id" text NOT NULL,
	"author_role" text NOT NULL,
	"author_name" text DEFAULT '' NOT NULL,
	"author_user_id" text,
	"kind" text DEFAULT 'COMMENT' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"from_status" text,
	"to_status" text,
	"internal" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_request_updates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "client_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"number" integer NOT NULL,
	"company_id" text NOT NULL,
	"project_id" text,
	"submitted_by_user_id" text,
	"submitted_by_name" text DEFAULT '' NOT NULL,
	"submitted_by_email" text,
	"channel" text DEFAULT 'TEXT' NOT NULL,
	"client_text" text DEFAULT '' NOT NULL,
	"audio_key" text,
	"audio_mime" text,
	"audio_bytes" integer,
	"audio_seconds" integer,
	"transcript" text,
	"language" text,
	"kind" text DEFAULT 'OTHER' NOT NULL,
	"priority" text DEFAULT 'NORMAL' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"client_ack" text,
	"ai_status" text DEFAULT 'PENDING' NOT NULL,
	"ai_model" text,
	"ai_error" text,
	"ai_at" timestamp with time zone,
	"edited_by_team" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'NEW' NOT NULL,
	"assignee_user_id" text,
	"assignee_freelancer_id" text,
	"task_id" text,
	"resolution_note" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"client_updated_at" timestamp with time zone,
	"client_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "client_request_updates" ADD CONSTRAINT "client_request_updates_request_id_client_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."client_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_client_request_updates_request" ON "client_request_updates" USING btree ("request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_client_requests_org_number" ON "client_requests" USING btree ("org_id","number");--> statement-breakpoint
CREATE INDEX "idx_client_requests_org_status" ON "client_requests" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "idx_client_requests_company" ON "client_requests" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_client_requests_ai" ON "client_requests" USING btree ("ai_status","created_at");