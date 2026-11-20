CREATE TYPE "public"."agent_kind" AS ENUM('ship_it', 'remix', 'launch_kit', 'portfolio', 'weekend_recap');--> statement-breakpoint
CREATE TYPE "public"."agent_run_status" AS ENUM('queued', 'running', 'needs_input', 'done', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."agent_sandbox_status" AS ENUM('active', 'closing', 'closed');--> statement-breakpoint
CREATE TABLE "agent_event_batches" (
	"run_id" uuid NOT NULL,
	"batch_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_event_batches_run_id_batch_id_pk" PRIMARY KEY("run_id","batch_id")
);
--> statement-breakpoint
CREATE TABLE "agent_events" (
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_events_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "agent_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"call_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"model" text NOT NULL,
	"role" text NOT NULL,
	"usage_pct" numeric(10, 6) NOT NULL,
	"unreported" boolean DEFAULT false NOT NULL,
	"status" integer,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"tokens_cache_read" integer DEFAULT 0 NOT NULL,
	"tokens_cache_write" integer DEFAULT 0 NOT NULL,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"agent" "agent_kind" NOT NULL,
	"parent_run_id" uuid,
	"entry_id" uuid,
	"status" "agent_run_status" DEFAULT 'queued' NOT NULL,
	"title" text,
	"prompt" text NOT NULL,
	"plan" jsonb,
	"sandbox_row_id" uuid,
	"tenant_slot" integer,
	"snapshot_id" text,
	"app_slug" text,
	"live_url" text,
	"repo_url" text,
	"step_count" integer DEFAULT 0 NOT NULL,
	"usage_pct" numeric(10, 6) DEFAULT 0 NOT NULL,
	"estimate_low_pct" numeric(10, 6),
	"estimate_high_pct" numeric(10, 6),
	"tokens_in" bigint DEFAULT 0 NOT NULL,
	"tokens_out" bigint DEFAULT 0 NOT NULL,
	"tokens_cache_read" bigint DEFAULT 0 NOT NULL,
	"tokens_cache_write" bigint DEFAULT 0 NOT NULL,
	"peak" boolean DEFAULT false NOT NULL,
	"scheduled_for" timestamp with time zone,
	"error" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_sandboxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"provider_id" text NOT NULL,
	"status" "agent_sandbox_status" DEFAULT 'active' NOT NULL,
	"tenants" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_ledger" (
	"user_id" uuid NOT NULL,
	"period" text NOT NULL,
	"granted_pct" numeric(10, 6) NOT NULL,
	"used_pct" numeric(10, 6) DEFAULT 0 NOT NULL,
	"bonus_pct" numeric(10, 6) DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_ledger_user_id_period_pk" PRIMARY KEY("user_id","period")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "lifetime_tokens" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "hide_lifetime_tokens" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_requests_call_idx" ON "agent_requests" USING btree ("run_id","call_id");--> statement-breakpoint
CREATE INDEX "agent_requests_run_idx" ON "agent_requests" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "agent_requests_user_idx" ON "agent_requests" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_requests_created_idx" ON "agent_requests" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_user_idx" ON "agent_runs" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_runs_status_idx" ON "agent_runs" USING btree ("status","scheduled_for","queued_at");--> statement-breakpoint
CREATE INDEX "agent_runs_sandbox_idx" ON "agent_runs" USING btree ("sandbox_row_id");--> statement-breakpoint
CREATE INDEX "agent_sandboxes_status_idx" ON "agent_sandboxes" USING btree ("status","expires_at");