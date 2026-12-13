-- `User.clerkId` is the only link between a gp-api user and their Clerk
-- identity, and since the Clerk migration every row created through the product
-- has had one. The rows that did not were the tail of the deleted register
-- flow, plus drift from a Clerk delete gp-api was never told about (there is no
-- webhook). Those have been resolved: production's 157 campaign-owning rows are
-- either bound to the identity Clerk already held, deleted as unreachable, or,
-- in one case, given a placeholder the owner cannot sign in with.
--
-- The assertion is the point, not decoration. Applying this to a database that
-- still holds a null fails the migration instead of silently shipping a schema
-- that disagrees with its data, and the release train stops before the API
-- deploy rather than after.
DO $$
DECLARE remaining bigint;
BEGIN
  SELECT count(*) INTO remaining FROM "user" WHERE "clerk_id" IS NULL;
  IF remaining > 0 THEN
    RAISE EXCEPTION
      'user.clerk_id cannot become NOT NULL: % row(s) still have no Clerk identity',
      remaining;
  END IF;
END $$;

ALTER TABLE "user" ALTER COLUMN "clerk_id" SET NOT NULL;
