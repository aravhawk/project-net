-- Backstop for the invite slot cap (10 + users.extra_slots). The service layer enforces this
-- under a row lock; this trigger guarantees the invariant even if a code path forgets.
CREATE OR REPLACE FUNCTION pn_enforce_invite_cap() RETURNS trigger AS $$
DECLARE
  cap integer;
  used integer;
BEGIN
  SELECT 10 + extra_slots INTO cap FROM users WHERE id = NEW.issuer_id FOR UPDATE;
  SELECT count(*) INTO used FROM invites
    WHERE issuer_id = NEW.issuer_id
      AND (status = 'redeemed' OR (status = 'open' AND expires_at > now()));
  IF used >= cap THEN
    RAISE EXCEPTION 'invite_cap_exceeded' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER invites_enforce_cap BEFORE INSERT ON invites
  FOR EACH ROW EXECUTE FUNCTION pn_enforce_invite_cap();
