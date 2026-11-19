ALTER TYPE "public"."notification_type" ADD VALUE 'weekend_win' BEFORE 'moderation';--> statement-breakpoint
CREATE TABLE "build_weekends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"theme" text NOT NULL,
	"brief" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"voting_ends_at" timestamp with time zone NOT NULL,
	"rewarded_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weekend_awards" (
	"weekend_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"entry_id" uuid NOT NULL,
	"signals" integer NOT NULL,
	"bonus_pct" numeric(10, 6) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekend_awards_weekend_id_rank_pk" PRIMARY KEY("weekend_id","rank")
);
--> statement-breakpoint
CREATE TABLE "weekend_entries" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"weekend_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"room_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weekend_members" (
	"weekend_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"room_id" uuid,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "weekend_members_weekend_id_user_id_pk" PRIMARY KEY("weekend_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "weekend_rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"weekend_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "build_weekends_starts_idx" ON "build_weekends" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "weekend_entries_weekend_idx" ON "weekend_entries" USING btree ("weekend_id");--> statement-breakpoint
CREATE UNIQUE INDEX "weekend_entries_room_idx" ON "weekend_entries" USING btree ("weekend_id","room_id") WHERE "weekend_entries"."room_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "weekend_entries_solo_idx" ON "weekend_entries" USING btree ("weekend_id","user_id") WHERE "weekend_entries"."room_id" is null;--> statement-breakpoint
CREATE INDEX "weekend_members_room_idx" ON "weekend_members" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX "weekend_members_user_idx" ON "weekend_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "weekend_rooms_weekend_idx" ON "weekend_rooms" USING btree ("weekend_id");