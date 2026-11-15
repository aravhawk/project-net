-- Founders invite without limits. The service layer skips the slot cap and the daily limit for role = 'founder';
-- this keeps the database backstop (0001_invite_cap_trigger.sql) in agreement. Everyone else keeps 10 + extra_slots.
CREATE OR REPLACE FUNCTION pn_enforce_invite_cap() RETURNS trigger AS $$
DECLARE
  cap integer;
  issuer_role role;
  used integer;
BEGIN
  SELECT 10 + extra_slots, users.role INTO cap, issuer_role FROM users WHERE id = NEW.issuer_id FOR UPDATE;
  IF issuer_role = 'founder' THEN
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
