CREATE TABLE "client_request_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"request_id" text NOT NULL,
	"author_role" text NOT NULL,
	"author_name" text,
	"author_user_id" text,
	"kind" text DEFAULT 'NOTE' NOT NULL,
	"from_status" text,
	"to_status" text,
	"body" text,
	"internal" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_request_updates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "client_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"company_id" text NOT NULL,
	"project_id" text,
	"submitted_by_user_id" text,
	"submitted_by_name" text,
	"channel" text NOT NULL,
	"client_text" text,
	"audio_path" text,
	"audio_mime" text,
	"audio_bytes" integer,
	"audio_seconds" integer,
	"transcript" text,
	"transcript_source" text,
	"language" text,
	"type" text DEFAULT 'OTHER' NOT NULL,
	"priority" text DEFAULT 'NORMAL' NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	"details" jsonb,
	"ai_status" text DEFAULT 'PENDING' NOT NULL,
	"ai_model" text,
	"ai_error" text,
	"triaged_at" timestamp with time zone,
	"status" text DEFAULT 'NEW' NOT NULL,
	"assignee_user_id" text,
	"assignee_freelancer_id" text,
	"task_id" text,
	"resolution_note" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "client_request_updates" ADD CONSTRAINT "client_request_updates_request_id_client_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."client_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_project_id_delivery_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."delivery_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_client_request_updates_request" ON "client_request_updates" USING btree ("request_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_client_requests_org_status" ON "client_requests" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "idx_client_requests_company" ON "client_requests" USING btree ("company_id","created_at");