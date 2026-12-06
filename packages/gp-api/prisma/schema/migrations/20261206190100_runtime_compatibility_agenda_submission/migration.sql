CREATE OR REPLACE FUNCTION "sync_runtime_compat_agenda_publication"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run_submission_id TEXT;
BEGIN
    IF NEW."agent_run_id" IS NOT NULL THEN
        SELECT ar."input" ->> 'submissionId' INTO run_submission_id
        FROM "agent_run" ar
        WHERE ar."id" = NEW."agent_run_id"
          AND jsonb_typeof(ar."input" -> 'submissionId') = 'string';
    END IF;

    IF NEW."agent_run_id" IS NOT NULL OR NEW."experiment_run_id" IS NOT NULL THEN
        UPDATE "user_agenda_upload" upload
        SET "published_at" = NEW."updated_at", "published_meeting_date" = NEW."meeting_date"
        WHERE upload."elected_office_id" = NEW."elected_office_id"
          AND CASE WHEN run_submission_id IS NOT NULL
              THEN upload."submission_id" = run_submission_id
              ELSE upload."agent_run_id" IS NOT DISTINCT FROM NEW."agent_run_id"
                  AND upload."experiment_run_id" IS NOT DISTINCT FROM NEW."experiment_run_id"
          END
          AND (upload."published_at" IS NULL OR upload."published_at" <= NEW."updated_at")
          AND (upload."published_at", upload."published_meeting_date")
              IS DISTINCT FROM (NEW."updated_at", NEW."meeting_date");
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "user_agenda_upload_runtime_compat_agenda_reset"
BEFORE UPDATE OF "submission_id", "agent_run_id", "experiment_run_id" ON "user_agenda_upload"
FOR EACH ROW WHEN (
    (NEW."submission_id" IS DISTINCT FROM OLD."submission_id" OR (
        (NEW."agent_run_id" IS NOT NULL OR NEW."experiment_run_id" IS NOT NULL)
        AND (NEW."agent_run_id", NEW."experiment_run_id") IS DISTINCT FROM (OLD."agent_run_id", OLD."experiment_run_id")
    ))
    AND (NEW."published_at", NEW."published_meeting_date") IS NOT DISTINCT FROM (OLD."published_at", OLD."published_meeting_date")
)
EXECUTE FUNCTION "clear_runtime_compat_agenda_publication"();
