-- The deploy that stopped reading `User.roles` is live, so no task serving
-- during this rollout names the column any more. That ordering is what makes
-- this safe: Prisma lists every mapped column in its SELECT, so dropping
-- `roles` while the previous release's tasks were still running would have
-- failed every `user` read for the length of the drain.
--
-- The column went with one live reader, a check in `assertReusableForMagicLink`
-- refusing a magic-link lead when any role was assigned. In production that
-- check protected nothing: all 786 role-bearing users have a Clerk identity,
-- so `assertReusablePasswordless` covers them, and no user with a role lacks
-- one. It was deleted with the column rather than replaced.
ALTER TABLE "user" DROP COLUMN "roles";

DROP TYPE "UserRole";
