CREATE TABLE "app_slugs" (
	"slug" text PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"run_id" uuid,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "app_slugs_user_idx" ON "app_slugs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_slugs_released_idx" ON "app_slugs" USING btree ("released_at");
--> statement-breakpoint
-- Apps built before addresses had an ownership record: the member whose run first used the address owns it.
INSERT INTO "app_slugs" ("slug", "user_id", "run_id", "created_at")
SELECT DISTINCT ON ("app_slug") "app_slug", "user_id", "id", "created_at"
FROM "agent_runs"
WHERE "app_slug" IS NOT NULL AND "agent" <> 'launch_kit'
ORDER BY "app_slug", "created_at" ASC
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
-- A run's title is now only a name the member chose; before, it also held the request cut at 80 characters when no name was given.
UPDATE "agent_runs" SET "title" = NULL WHERE "title" = "prompt" OR ("title" LIKE '%...' AND starts_with("prompt", left("title", length("title") - 3)));
