-- #4731 removed the last reader and writer of the `content` table: the content
-- module and its `GET /v1/content/type/:type` and M2M `GET /v1/content/sync`
-- routes, the preview-only Contentful sync and the seed mirror. That release is
-- live in prod, so no task serving during this rollout queries `content` or
-- maps the `ContentType` enum any more. Dropping the table in the same release
-- that stopped using it would have failed the old tasks' content routes with
-- P2021 for the length of the drain (packages/gp-api/prisma/AGENTS.md,
-- #3891/#3893, #4463/#4492, #4604/#4611).
DROP TABLE "content";

DROP TYPE "ContentType";
