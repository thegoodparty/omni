BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '30s';
SET LOCAL extra_float_digits = 3;
SET LOCAL row_security = off;

-- Fail rather than queue behind a reader or writer during a rolling deploy.
-- Keep the parity check and the drop in the same locked transaction.
LOCK TABLE ONLY public.experiment_run IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE ONLY staff_agent_history.archived_run, ONLY public.deploy_backfill
    IN SHARE MODE NOWAIT;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.experiment_run
        WHERE status::text NOT IN ('COMPLETED', 'FAILED', 'SUPERSEDED')
    ) THEN
        RAISE EXCEPTION 'Cannot drop experiment_run while legacy runs are active';
    END IF;

    -- Only a fresh database can legitimately have no preservation marker.
    IF NOT EXISTS (
        SELECT 1 FROM public.deploy_backfill WHERE name = '2026-12-07-legacy-run-preservation'
    ) AND (
        EXISTS (SELECT 1 FROM public.experiment_run)
        OR EXISTS (SELECT 1 FROM staff_agent_history.archived_run)
        OR EXISTS (SELECT 1 FROM public.deploy_backfill)
        OR EXISTS (SELECT 1 FROM public.organization)
    ) THEN
        RAISE EXCEPTION 'Cannot drop experiment_run without the legacy preservation marker';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.experiment_run AS source
        FULL JOIN staff_agent_history.archived_run AS archive USING (run_id)
        WHERE source.run_id IS NULL OR archive.run_id IS NULL
            OR to_jsonb(source) IS DISTINCT FROM to_jsonb(archive)
    ) THEN
        RAISE EXCEPTION 'Cannot drop experiment_run: source and private archive differ';
    END IF;
END;
$$;

DROP TRIGGER experiment_run_runtime_compat_dispatch_guard ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_dispatch_release ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_tracker_coverage ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_compliance_owner ON public.experiment_run RESTRICT;
DROP FUNCTION public.sync_runtime_compat_compliance_owner() RESTRICT;
DROP FUNCTION staff_agent_history.preserve_legacy_runs() RESTRICT;

DO $$
BEGIN
    -- RESTRICT alone misses table-owned triggers, publication membership, and
    -- relation references in PL/pgSQL and string-body SQL routines.
    IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public.experiment_run'::regclass AND NOT tgisinternal
    ) OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_publication_rel
        WHERE prrelid = 'public.experiment_run'::regclass
    ) OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_publication_tables
        WHERE schemaname = 'public' AND tablename = 'experiment_run'
            AND pubname <> 'databricks_lakeflow'
    ) OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc
        WHERE prosrc ~* '\m(experiment_run|ExperimentRunStatus|preserve_legacy_runs|sync_runtime_compat_compliance_owner)\M'
    ) THEN
        RAISE EXCEPTION 'Cannot drop experiment_run: an unexpected trigger, publication, or routine still depends on it';
    END IF;
END;
$$;

DROP TABLE public.experiment_run RESTRICT;
DROP TYPE public."ExperimentRunStatus" RESTRICT;

COMMIT;
