-- #4604 removed the last reader and writer of these three columns: the
-- `PUT /users/:id/password` route, the bcrypt compare it called, and the
-- password reset token plumbing that no route reached. That release is live in
-- prod, so no task serving during this rollout maps them any more. Prisma
-- lists every mapped column in its SELECT, so dropping them while the previous
-- release's tasks were still serving would have failed every `user` read for
-- the length of the drain (`packages/gp-api/prisma/AGENTS.md`, #3891/#3893,
-- #4463/#4492).
--
-- `password` (a bcrypt hash) and `password_reset_token` (plaintext) were the
-- only reason `user` was read column by column by `databricks_federation`
-- instead of through the table-level grant every other table gets
-- (20261026120000_add_databricks_federation_role). With them gone the table
-- goes back to `GRANT SELECT ON TABLE public.user`: an empty column exclusion
-- would leave columns added later unreadable until a migration remembered to
-- grant them, which is the opposite of the default.
ALTER TABLE "user"
  DROP COLUMN "password",
  DROP COLUMN "password_reset_token",
  DROP COLUMN "has_password";

-- Restore the table-level grant the column-level grant replaced, and drop the
-- per-column grants it left behind so the table is on the same footing as
-- every other table in `public`.
REVOKE SELECT ON TABLE public."user" FROM databricks_federation;
GRANT SELECT ON TABLE public."user" TO databricks_federation;
