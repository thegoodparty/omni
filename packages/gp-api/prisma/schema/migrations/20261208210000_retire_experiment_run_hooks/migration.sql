BEGIN;

SET LOCAL lock_timeout = '1s';

DROP TRIGGER experiment_run_runtime_compat_dispatch_guard ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_dispatch_release ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_compliance_owner ON public.experiment_run RESTRICT;
DROP TRIGGER experiment_run_runtime_compat_tracker_coverage ON public.experiment_run RESTRICT;

DROP FUNCTION public.sync_runtime_compat_compliance_owner() RESTRICT;
DROP FUNCTION staff_agent_history.preserve_legacy_runs() RESTRICT;

COMMIT;
