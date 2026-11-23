CREATE TABLE "agent_authorizations" (
	"run_id" uuid NOT NULL,
	"call_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"agent" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_authorizations_run_id_call_id_pk" PRIMARY KEY("run_id","call_id")
);
--> statement-breakpoint
ALTER TABLE "agent_requests" ADD COLUMN "agent" text;--> statement-breakpoint
CREATE INDEX "agent_authorizations_user_idx" ON "agent_authorizations" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_authorizations_created_idx" ON "agent_authorizations" USING btree ("created_at");--> statement-breakpoint
UPDATE "agent_requests" SET "agent" = "agent_runs"."agent" FROM "agent_runs" WHERE "agent_requests"."run_id" = "agent_runs"."id" AND "agent_requests"."agent" IS NULL;
