-- 1. Cancelled and expired invitations are no longer kept. Delete the ones already stored (a mistyped address or a
--    note on a cancelled invitation should not live on). Accepted invitations stay: they are the lineage.
DELETE FROM invites
 WHERE status IN ('revoked', 'expired')
    OR (status = 'open' AND expires_at <= now());
--> statement-breakpoint
-- 2. Verification is optional now (it only earns the checkmark). A member who registered but was still waiting on
--    verification becomes active, as every new member does at registration.
UPDATE users
   SET status = 'active',
       activated_at = COALESCE(activated_at, now())
 WHERE status = 'pending_verification';
