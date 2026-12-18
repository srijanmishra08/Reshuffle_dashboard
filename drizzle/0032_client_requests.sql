CREATE TABLE "client_request_events" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"request_id" text NOT NULL,
	"kind" text NOT NULL,
	"author_role" text NOT NULL,
	"author_name" text DEFAULT '' NOT NULL,
	"author_user_id" text,
	"body" text DEFAULT '' NOT NULL,
	"status" text,
	"internal" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_request_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "client_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"ref" integer NOT NULL,
	"company_id" text NOT NULL,
	"project_id" text,
	"channel" text DEFAULT 'TEXT' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"transcript" text,
	"audio_path" text,
	"audio_mime" text,
	"audio_bytes" integer,
	"audio_seconds" integer,
	"language" text,
	"kind" text DEFAULT 'QUESTION' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"priority" text DEFAULT 'MEDIUM' NOT NULL,
	"triaged_by" text,
	"triage" jsonb,
	"status" text DEFAULT 'NEW' NOT NULL,
	"assignee_user_id" text,
	"assignee_freelancer_id" text,
	"task_id" text,
	"resolution" text,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"submitted_by_user_id" text,
	"submitted_by_name" text DEFAULT '' NOT NULL,
	"submitted_by_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "client_request_events" ADD CONSTRAINT "client_request_events_request_id_client_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."client_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_project_id_delivery_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."delivery_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_assignee_freelancer_id_freelancers_id_fk" FOREIGN KEY ("assignee_freelancer_id") REFERENCES "public"."freelancers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_requests" ADD CONSTRAINT "client_requests_task_id_project_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."project_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_client_request_events_request" ON "client_request_events" USING btree ("request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_client_requests_org_ref" ON "client_requests" USING btree ("org_id","ref");--> statement-breakpoint
CREATE INDEX "idx_client_requests_org_status" ON "client_requests" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "idx_client_requests_company" ON "client_requests" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_client_requests_freelancer" ON "client_requests" USING btree ("assignee_freelancer_id");--> statement-breakpoint
CREATE INDEX "idx_client_requests_submitter" ON "client_requests" USING btree ("submitted_by_user_id","created_at");