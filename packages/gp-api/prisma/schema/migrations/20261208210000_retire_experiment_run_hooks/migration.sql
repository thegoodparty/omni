BEGIN;

SET LOCAL lock_timeout = '1s';

-- A queued exclusive lock would block new reporting readers. The exception
-- rolls back each failed lock attempt before sleeping.
DO $$
BEGIN
    FOR attempt IN 1..250 LOOP
        BEGIN
            LOCK TABLE ONLY public.experiment_run IN ACCESS EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            IF attempt = 250 THEN
                RAISE;
            END IF;
            PERFORM pg_sleep(0.1);
        END;
    END LOOP;
END;
$$;

DROP TRIGGER experiment_run_runtime_compat_dispatch_guard ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_dispatch_release ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_compliance_owner ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_tracker_coverage ON public.experiment_run RESTRICT;

DROP FUNCTION public.sync_runtime_compat_compliance_owner() RESTRICT;
DROP FUNCTION staff_agent_history.preserve_legacy_runs() RESTRICT;

COMMIT;
