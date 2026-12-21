CREATE TABLE "support_tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"number" integer NOT NULL,
	"company_id" text NOT NULL,
	"project_id" text,
	"channel" text DEFAULT 'TEXT' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"audio_path" text,
	"audio_mime" text,
	"audio_seconds" integer,
	"language" text DEFAULT 'ENGLISH' NOT NULL,
	"kind" text DEFAULT 'QUESTION' NOT NULL,
	"priority" text DEFAULT 'NORMAL' NOT NULL,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"triage" text DEFAULT 'RULES' NOT NULL,
	"triage_model" text,
	"status" text DEFAULT 'NEW' NOT NULL,
	"assignee_id" text,
	"task_id" text,
	"resolution" text,
	"resolved_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_by_name" text,
	"created_by_email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "support_tickets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ticket_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"ticket_id" text NOT NULL,
	"author_role" text NOT NULL,
	"author_name" text DEFAULT '' NOT NULL,
	"author_user_id" text,
	"body" text DEFAULT '' NOT NULL,
	"internal" boolean DEFAULT false NOT NULL,
	"status_from" text,
	"status_to" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ticket_updates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_project_id_delivery_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."delivery_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_task_id_project_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."project_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_updates" ADD CONSTRAINT "ticket_updates_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_support_tickets_number" ON "support_tickets" USING btree ("org_id","number");--> statement-breakpoint
CREATE INDEX "idx_support_tickets_org_status" ON "support_tickets" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_support_tickets_company" ON "support_tickets" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "idx_ticket_updates_ticket" ON "ticket_updates" USING btree ("ticket_id","created_at");