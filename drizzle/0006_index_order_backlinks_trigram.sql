-- Substring search (entry titles, tags) uses trigram indexes. pg_trgm ships with Postgres and is available on Neon;
-- PGlite loads it in lib/db/core.ts and test/db.ts. Creating it needs a role with CREATE on the database (Neon's
-- default owner role has it).
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
-- Every entry a markdown body links to: each `/e/<uuid>` anywhere in it (relative links, full URLs, /e/<id>/edit),
-- any case. The pattern accepts only well-formed uuids, so the cast never fails. Backs entries.linked_entry_ids.
CREATE OR REPLACE FUNCTION pn_entry_links(body text) RETURNS uuid[]
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$
    select coalesce(array_agg(distinct m[1]::uuid), '{}'::uuid[])
    from regexp_matches(body, '/e/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'gi') as m
  $$;--> statement-breakpoint
-- An entry's tags as one string, so a trigram index can pre-filter tag substring search. array_to_string is only
-- STABLE in general (element output can depend on settings); for text[] it is not, hence this IMMUTABLE wrapper.
CREATE OR REPLACE FUNCTION pn_tags_text(tags text[]) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$ select array_to_string(tags, ' ') $$;--> statement-breakpoint
DROP INDEX "audit_log_created_idx";--> statement-breakpoint
DROP INDEX "collections_owner_idx";--> statement-breakpoint
DROP INDEX "entries_published_idx";--> statement-breakpoint
DROP INDEX "entries_author_idx";--> statement-breakpoint
DROP INDEX "entries_space_idx";--> statement-breakpoint
DROP INDEX "entries_parent_idx";--> statement-breakpoint
DROP INDEX "notifications_user_idx";--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "linked_entry_ids" uuid[] GENERATED ALWAYS AS (pn_entry_links(body_md)) STORED;--> statement-breakpoint
CREATE INDEX "bookmarks_user_created_idx" ON "bookmarks" USING btree ("user_id","created_at" DESC NULLS FIRST,"entry_id");--> statement-breakpoint
CREATE INDEX "entries_linked_idx" ON "entries" USING gin ("linked_entry_ids");--> statement-breakpoint
CREATE INDEX "entries_title_trgm_idx" ON "entries" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "entries_tags_trgm_idx" ON "entries" USING gin (pn_tags_text("tags") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "users_activated_idx" ON "users" USING btree ("activated_at" DESC NULLS FIRST,"id") WHERE "users"."activated_at" is not null;--> statement-breakpoint
CREATE INDEX "audit_log_created_idx" ON "audit_log" USING btree ("created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "collections_owner_idx" ON "collections" USING btree ("owner_id","updated_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "entries_published_idx" ON "entries" USING btree ("published_at" DESC NULLS FIRST,"id");--> statement-breakpoint
CREATE INDEX "entries_author_idx" ON "entries" USING btree ("author_id","published_at" DESC NULLS FIRST,"id");--> statement-breakpoint
CREATE INDEX "entries_space_idx" ON "entries" USING btree ("space_id","published_at" DESC NULLS FIRST,"id");--> statement-breakpoint
CREATE INDEX "entries_parent_idx" ON "entries" USING btree ("parent_id","published_at" DESC NULLS FIRST,"id");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at" DESC NULLS FIRST,"id");