-- The `content` table held a mirror of Contentful entries, written only by a
-- preview-only sync (the IS_PREVIEW step in docker-entrypoint.sh) and read only
-- by GET /v1/content/type/:type and GET /v1/content/sync. Prod never populated
-- it: the last prod consumer went with the legacy AI content generation, and
-- this change deletes the Content model, the route, the sync and the
-- Contentful vendor module.
--
-- Unlike a column drop, no old task can fail here. Prisma names every mapped
-- column of a model it queries, but the previous release's tasks never query
-- `content` either: the model is removed from the schema in this same change,
-- so nothing reads the table once this is deployed. The drop can land with the
-- removal rather than one deploy later.
DROP TABLE "content";

DROP TYPE "ContentType";
