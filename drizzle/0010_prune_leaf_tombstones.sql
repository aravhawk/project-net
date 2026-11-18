-- Deletions made before #26 left a "Former member" row even when the member invited nobody, so the inviter's slot stayed
-- spent. Remove every deleted member nobody was invited by, with the invitations and slot grants that point at it, and
-- repeat so a tombstone left with nobody below it goes too. Same rule as removeLeaf in lib/account/deletion.ts; tombstones
-- that still have members under them stay. Running it again removes nothing.
DO $$
DECLARE
  leaf_ids uuid[];
BEGIN
  LOOP
    SELECT coalesce(array_agg(u.id), '{}') INTO leaf_ids FROM users u
      WHERE u.status = 'deleted' AND NOT EXISTS (SELECT 1 FROM users c WHERE c.invited_by_id = u.id);
    EXIT WHEN cardinality(leaf_ids) = 0;
    DELETE FROM invites WHERE redeemed_by_id = ANY (leaf_ids) OR issuer_id = ANY (leaf_ids);
    DELETE FROM slot_grants WHERE user_id = ANY (leaf_ids);
    DELETE FROM users WHERE id = ANY (leaf_ids);
  END LOOP;
END $$;
