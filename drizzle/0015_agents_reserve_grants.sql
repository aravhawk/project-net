CREATE TABLE "reserve_grants" (
	"period" text PRIMARY KEY NOT NULL,
	"granted_pct" numeric(10, 6) DEFAULT 0 NOT NULL
);
--> statement-breakpoint
INSERT INTO "reserve_grants" ("period", "granted_pct") SELECT "period", sum("bonus_pct") FROM "usage_ledger" WHERE "bonus_pct" > 0 GROUP BY "period";
