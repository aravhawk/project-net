ALTER TYPE "public"."notification_type" ADD VALUE 'remix' BEFORE 'moderation';--> statement-breakpoint
CREATE TABLE "remixes" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"parent_entry_id" uuid NOT NULL,
	"run_id" uuid,
	"depth" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "remixes_parent_idx" ON "remixes" USING btree ("parent_entry_id","created_at");--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "remix_of_entry_id" uuid;--> statement-breakpoint
CREATE INDEX "agent_runs_entry_idx" ON "agent_runs" USING btree ("entry_id");