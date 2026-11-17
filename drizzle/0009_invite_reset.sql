ALTER TABLE "users" ADD COLUMN "invite_reset_at" timestamp with time zone;--> statement-breakpoint
-- A member who leaves outreach starts the invitation count over (users.invite_reset_at, set by the role change): only
-- invitations created since then count against the cap of 10 + extra_slots. Earlier ones stay valid and can be accepted.
-- This keeps the database backstop (0008_outreach_role.sql) in agreement with lib/invites/slots.ts.
CREATE OR REPLACE FUNCTION pn_enforce_invite_cap() RETURNS trigger AS $$
DECLARE
  cap integer;
  issuer_role text;
  reset_at timestamptz;
  used integer;
BEGIN
  SELECT 10 + extra_slots, users.role::text, users.invite_reset_at INTO cap, issuer_role, reset_at FROM users WHERE id = NEW.issuer_id FOR UPDATE;
  IF issuer_role IN ('founder', 'outreach') THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO used FROM invites
    WHERE issuer_id = NEW.issuer_id
      AND created_at >= coalesce(reset_at, '-infinity'::timestamptz)
      AND (status = 'redeemed' OR (status = 'open' AND expires_at > now()));
  IF used >= cap THEN
    RAISE EXCEPTION 'invite_cap_exceeded' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
