ALTER TABLE "users" ADD COLUMN "purge_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "clerk_revision" bigint;