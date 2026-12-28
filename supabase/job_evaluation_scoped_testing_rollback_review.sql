-- REVIEW ONLY. Disable TEST and drain requests first. Keep test history,
-- disjoint request keys, cost attribution and standalone quota exclusions.
-- This is a feature rollback, not a destructive uninstall. See runbook.
begin;
set local lock_timeout = '3s';

alter table public.job_evaluation_configuration
  drop constraint job_evaluation_configuration_mode_check,
  add constraint job_evaluation_configuration_mode_check check (mode in ('off','on'));
alter table public.job_requirement_parser_configuration
  drop constraint job_requirement_parser_configuration_mode_check,
  add constraint job_requirement_parser_configuration_mode_check check (mode in ('off','on'));
alter table public.evidence_matching_configuration
  drop constraint evidence_matching_configuration_mode_check,
  add constraint evidence_matching_configuration_mode_check check (mode in ('off','on'));

drop function public.admin_set_job_evaluation_test_mode(boolean);
drop function public.admin_set_job_evaluation_test_account(uuid,integer,timestamptz);
drop function public.admin_get_job_evaluation_testing();
drop function public.begin_test_job_evaluation(uuid,text);
drop function public.reserve_test_job_evaluation_step(uuid,uuid,text);
drop function public.job_evaluation_test_lease_seconds(uuid);

-- Invalidate abandoned test leases before restoring the original RPC.
update public.job_evaluations
set status = 'failed', outcome = 'disabled', failed_stage = 'pipeline',
    lease_token = null, lease_expires_at = null, updated_at = now(), completed_at = now()
where test_grant_id is not null and status = 'reserved';
update public.job_evaluation_test_accounts
set run_limit = 0, grant_id = gen_random_uuid(), expires_at = now(), updated_at = now()
where run_limit > 0;

drop function public.reserve_job_evaluation_cycle_attempt(uuid,uuid,text);
alter function public.record_job_evaluation_cycle_attempt(uuid,uuid,text)
  rename to reserve_job_evaluation_cycle_attempt;
grant execute on function public.reserve_job_evaluation_cycle_attempt(uuid,uuid,text) to service_role;
commit;
