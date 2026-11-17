ALTER TYPE "public"."role" ADD VALUE 'outreach' BEFORE 'moderator';--> statement-breakpoint
-- Outreach members invite without limits, like founders (see lib/roles.ts). The service layer skips the slot cap and
-- the daily limit for both roles; this keeps the database backstop (0003_founders_unlimited_invites.sql) in agreement.
-- The role is compared as text because a value added in this same migration cannot be used until it commits.
CREATE OR REPLACE FUNCTION pn_enforce_invite_cap() RETURNS trigger AS $$
DECLARE
  cap integer;
  issuer_role text;
  used integer;
BEGIN
  SELECT 10 + extra_slots, users.role::text INTO cap, issuer_role FROM users WHERE id = NEW.issuer_id FOR UPDATE;
  IF issuer_role IN ('founder', 'outreach') THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO used FROM invites
    WHERE issuer_id = NEW.issuer_id
      AND (status = 'redeemed' OR (status = 'open' AND expires_at > now()));
  IF used >= cap THEN
    RAISE EXCEPTION 'invite_cap_exceeded' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
