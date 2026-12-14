-- Consent belongs to the office, not to the person.
--
-- The stored consent label agrees to share an address "with the office I
-- joined" and to hear from them by email and text. That is an agreement with
-- one specific office, and a resident can join more than one. Keeping it on
-- `resident_profile` (one row per user) meant a resident who joined a second
-- office passed the resident membership check, was handed the first office's
-- profile, and never gave the second office its own consent. Overwriting the
-- row would have re-stamped the first office's evidence too.
--
-- The ADDRESS is still a fact about the person and stays once, on
-- `resident_profile`: a second office must not re-ask for it. So this moves
-- only `consent_version` and `consent_accepted_at` onto the per-office row
-- that already exists for exactly this pair, `organization_membership`
-- (unique on `(organization_slug, user_id)`).
--
-- Both columns are nullable: a membership of any other role never carries
-- consent, and a resident of this office who has not finished setup carries
-- none yet. `consent_accepted_at IS NOT NULL` is the new "this office has its
-- consent" test.

ALTER TABLE "organization_membership" ADD COLUMN "consent_version" TEXT,
ADD COLUMN "consent_accepted_at" TIMESTAMP(3);

-- Backfill before dropping: the only writer of `resident_profile` is the
-- resident onboarding step, which requires a resident membership on the office
-- it is saving for, so every existing profile row's consent was given to that
-- office.
UPDATE "organization_membership" AS membership
SET
  "consent_version" = profile."consent_version",
  "consent_accepted_at" = profile."consent_accepted_at"
FROM "resident_profile" AS profile
WHERE
  profile."user_id" = membership."user_id"
  -- Compared as text: `resident` was added to this enum by an earlier
  -- migration, and a replayed migration set runs in one transaction, where the
  -- new value is not yet committed and cannot be read as the enum.
  AND membership."role"::text = 'resident';

ALTER TABLE "resident_profile"
DROP COLUMN "consent_version",
DROP COLUMN "consent_accepted_at";
