-- REVIEW ONLY. Apply once after the seven evaluation files and joint review.
-- Compare live constraints, RPC bodies, owners and grants first. See
-- docs/SCOPED_AI_TESTING.md for deployment, verification and rollback.
begin;
set local lock_timeout = '3s';

-- Old readers treat 'test' as disabled. No mode or production limit changes.
alter table public.job_evaluation_configuration
  drop constraint job_evaluation_configuration_mode_check,
  add constraint job_evaluation_configuration_mode_check check (mode in ('off','on','test'));
alter table public.job_requirement_parser_configuration
  drop constraint job_requirement_parser_configuration_mode_check,
  add constraint job_requirement_parser_configuration_mode_check check (mode in ('off','on','test'));
alter table public.evidence_matching_configuration
  drop constraint evidence_matching_configuration_mode_check,
  add constraint evidence_matching_configuration_mode_check check (mode in ('off','on','test'));

-- Absolute lifetime caps. Changing or revoking a grant never resets usage.
create table public.job_evaluation_test_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  grant_id uuid not null default gen_random_uuid(),
  run_limit integer not null check (run_limit between 0 and 1000),
  used integer not null default 0 check (used >= 0),
  expires_at timestamptz not null check (isfinite(expires_at)),
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.job_evaluation_test_accounts enable row level security;
revoke all on public.job_evaluation_test_accounts from public, anon, authenticated, service_role;

-- The production begin RPC accepts exactly 64 hex digits. Disjoint keys
-- prevent an interrupted TEST run being resumed with production credentials.
alter table public.job_evaluations
  add column test_grant_id uuid,
  add column test_matching_started boolean not null default false,
  drop constraint job_evaluations_request_key_check,
  add constraint job_evaluations_request_key_check check (
    case when test_grant_id is null then request_key ~ '^[0-9a-f]{64}$'
         else request_key ~ '^test:[0-9a-f]{64}$' and not quota_charged end
  ) not valid;
alter table public.job_requirement_parse_attempts add column is_test boolean not null default false;
alter table public.evidence_matching_attempts add column is_test boolean not null default false;

-- The invoker view joins prices. Grant only the columns it actually reads.
grant select (model, input_usd_per_mtok, output_usd_per_mtok)
  on public.ai_model_prices to service_role;

-- Do not change existing totals. Keep the label even if the run link is cleared.
create view public.scoped_ai_attempt_costs with (security_invoker = true) as
select c.*, case c.cycle when 'requirements' then p.is_test when 'evidence' then m.is_test end as is_test
from public.ai_attempt_costs c
left join public.job_requirement_parse_attempts p on c.cycle = 'requirements' and p.id = c.attempt_id
left join public.evidence_matching_attempts m on c.cycle = 'evidence' and m.id = c.attempt_id;
revoke all on public.scoped_ai_attempt_costs from public, anon, authenticated, service_role;
grant select on public.scoped_ai_attempt_costs to service_role;

create function public.admin_set_job_evaluation_test_account(
  p_user_id uuid, p_run_limit integer, p_expires_at timestamptz
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_account public.job_evaluation_test_accounts%rowtype;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Admin required' using errcode = '42501';
  end if;
  if p_user_id is null or p_run_limit is null or p_run_limit not between 0 and 1000
     or (p_run_limit > 0 and (p_expires_at is null or not isfinite(p_expires_at) or p_expires_at <= clock_timestamp())) then
    raise exception 'Invalid test grant' using errcode = '22023';
  end if;
  insert into public.job_evaluation_test_accounts (user_id, run_limit, expires_at, updated_by)
  values (p_user_id, p_run_limit, case when p_run_limit = 0 then now() else p_expires_at end, auth.uid())
  on conflict (user_id) do update
  set run_limit = excluded.run_limit, expires_at = excluded.expires_at,
      grant_id = gen_random_uuid(), updated_at = now(), updated_by = auth.uid()
  returning * into v_account;
  return to_jsonb(v_account) - 'grant_id';
end;
$$;

create function public.admin_set_job_evaluation_test_mode(p_enabled boolean)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_mode text := case when p_enabled then 'test' else 'off' end;
  v_expected text := case when p_enabled then 'off' else 'test' end;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Admin required' using errcode = '42501';
  end if;
  -- Never turn production on, or displace an ON deployment.
  if p_enabled is null then raise exception 'Mode required'; end if;
  update public.job_evaluation_configuration set mode = v_mode, updated_at = now()
  where singleton and mode = v_expected;
  if not found then raise exception 'Unexpected pipeline mode'; end if;
  update public.job_requirement_parser_configuration set mode = v_mode, updated_at = now()
  where singleton and mode = v_expected and
    (not p_enabled or (provider_id = 'openrouter_responses' and provider_model = 'openai/gpt-5-mini'));
  if not found then raise exception 'Unexpected parser configuration'; end if;
  update public.evidence_matching_configuration set mode = v_mode, updated_at = now()
  where singleton and mode = v_expected and
    (not p_enabled or (provider_id = 'openrouter_responses' and provider_model = 'openai/gpt-5-mini'));
  if not found then raise exception 'Unexpected matching configuration'; end if;
  if p_enabled then
    if not exists (select 1 from public.job_evaluation_test_accounts
                   where used < run_limit and expires_at > clock_timestamp()) then
      raise exception 'No active test grant';
    end if;
  else
    update public.job_evaluation_test_accounts
    set run_limit = 0, expires_at = now(), grant_id = gen_random_uuid(), updated_at = now(), updated_by = auth.uid()
    where run_limit > 0;
  end if;
  return v_mode;
end;
$$;

create function public.admin_get_job_evaluation_testing()
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Admin required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'mode', (select mode from public.job_evaluation_configuration where singleton),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a) - 'grant_id') from public.job_evaluation_test_accounts a), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.admin_set_job_evaluation_test_account(uuid,integer,timestamptz),
  public.admin_set_job_evaluation_test_mode(boolean), public.admin_get_job_evaluation_testing()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_job_evaluation_test_account(uuid,integer,timestamptz),
  public.admin_set_job_evaluation_test_mode(boolean), public.admin_get_job_evaluation_testing() to authenticated;

-- Private helper. Hold the configuration locks through reservation so a
-- change of mode cannot race the final check. Also recheck eligibility.
create function public.job_evaluation_test_lease_seconds(p_user_id uuid)
returns integer language plpgsql set search_path = pg_catalog as $$
declare
  v_seconds integer;
begin
  select lease_seconds into v_seconds from public.job_evaluation_configuration
  where singleton and mode = 'test' for share;
  if not found then return null; end if;
  perform 1 from public.job_requirement_parser_configuration where singleton and mode = 'test'
    and provider_id = 'openrouter_responses' and provider_model = 'openai/gpt-5-mini' for share;
  if not found then return null; end if;
  perform 1 from public.evidence_matching_configuration where singleton and mode = 'test'
    and provider_id = 'openrouter_responses' and provider_model = 'openai/gpt-5-mini' for share;
  if not found then return null; end if;
  if not exists (
    select 1 from public.applicants a
    join public.applications ap on ap.applicant_id = a.id and ap.status = 'accepted'
    join public.career_profiles cp on cp.user_id = a.auth_user_id and cp.profile_data is not null
    where a.auth_user_id = p_user_id
  ) then return null; end if;
  return v_seconds;
end;
$$;
revoke all on function public.job_evaluation_test_lease_seconds(uuid) from public, anon, authenticated, service_role;

create function public.begin_test_job_evaluation(p_user_id uuid, p_request_key text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_account public.job_evaluation_test_accounts%rowtype;
  v_row public.job_evaluations%rowtype;
  v_seconds integer;
  v_token uuid := gen_random_uuid();
  v_disabled constant jsonb := '{"state":"disabled"}';
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Unauthorized'; end if;
  if p_user_id is null or p_request_key is null or p_request_key !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid test request' using errcode = '22023';
  end if;
  v_seconds := public.job_evaluation_test_lease_seconds(p_user_id);
  if v_seconds is null then return v_disabled; end if;

  -- Serialize ALL keys for this account. No daily reset, no refunds, no
  -- replacement lease, even after a crash or an ambiguous network timeout.
  select * into v_account from public.job_evaluation_test_accounts
  where user_id = p_user_id for update;
  if not found or v_account.run_limit = 0 or v_account.expires_at <= clock_timestamp() then
    return v_disabled;
  end if;
  select * into v_row from public.job_evaluations
  where user_id = p_user_id and request_key = 'test:' || p_request_key for update;
  if found then
    if v_row.status = 'succeeded' then
      return jsonb_build_object('state', 'completed', 'evaluation_id', v_row.id, 'result', v_row.result,
        'requirements_checkpoint', v_row.requirements_checkpoint, 'evidence_checkpoint', v_row.evidence_checkpoint);
    end if;
    if v_row.status = 'reserved' and v_row.lease_expires_at > clock_timestamp() then
      return jsonb_build_object('state','in_progress');
    end if;
    return jsonb_build_object('state','quota_exceeded');
  end if;

  update public.job_evaluation_test_accounts set used = used + 1
  where user_id = p_user_id and used < run_limit and expires_at > clock_timestamp();
  if not found then return jsonb_build_object('state','quota_exceeded'); end if;
  insert into public.job_evaluations (user_id, request_key, test_grant_id, lease_token, lease_expires_at)
  values (p_user_id, 'test:' || p_request_key, v_account.grant_id, v_token,
          clock_timestamp() + make_interval(secs => v_seconds))
  returning id into v_row.id;
  return jsonb_build_object('state','started','evaluation_id',v_row.id,'lease_token',v_token);
end;
$$;

-- Keep the reviewed attribution implementation private. Only the guarded
-- entry points below may call it, including during a rolling upgrade.
alter function public.reserve_job_evaluation_cycle_attempt(uuid,uuid,text)
  rename to record_job_evaluation_cycle_attempt;
revoke all on function public.record_job_evaluation_cycle_attempt(uuid,uuid,text)
  from public, anon, authenticated, service_role;

create function public.reserve_job_evaluation_cycle_attempt(p_evaluation_id uuid, p_lease_token uuid, p_step text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Unauthorized'; end if;
  perform 1 from public.job_evaluation_configuration where singleton and mode = 'on' for share;
  if not found or p_lease_token is null or not exists (
    select 1 from public.job_evaluations where id = p_evaluation_id and test_grant_id is null
  ) then return jsonb_build_object('state','lease_lost'); end if;
  return public.record_job_evaluation_cycle_attempt(p_evaluation_id,p_lease_token,p_step);
end;
$$;

create function public.reserve_test_job_evaluation_step(p_evaluation_id uuid, p_lease_token uuid, p_step text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_row public.job_evaluations%rowtype;
  v_user_id uuid;
  v_account public.job_evaluation_test_accounts%rowtype;
  v_result jsonb;
  v_denied constant jsonb := '{"state":"exhausted"}';
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Unauthorized'; end if;
  select user_id into v_user_id from public.job_evaluations
  where id = p_evaluation_id and test_grant_id is not null and lease_token = p_lease_token;
  if not found or public.job_evaluation_test_lease_seconds(v_user_id) is null then return v_denied; end if;
  select * into v_account from public.job_evaluation_test_accounts where user_id = v_user_id for share;
  if not found then return v_denied; end if;
  select * into v_row from public.job_evaluations
  where id = p_evaluation_id and status = 'reserved' and lease_token = p_lease_token
    and test_grant_id = v_account.grant_id for update;
  if not found or v_row.lease_expires_at is null or v_row.lease_expires_at <= clock_timestamp()
     or v_account.expires_at <= clock_timestamp() or v_account.used not between 1 and v_account.run_limit then
    return v_denied;
  end if;

  if p_step = 'matching' then
    if v_row.evidence_matching_attempt_count <> 1 or v_row.test_matching_started then return v_denied; end if;
    update public.job_evaluations set test_matching_started = true where id = p_evaluation_id;
    return jsonb_build_object('state','authorized');
  elsif p_step = 'requirements' then
    if v_row.requirement_parse_attempt_count <> 0 or v_row.requirements_checkpoint is not null then return v_denied; end if;
  elsif p_step = 'evidence' then
    if v_row.evidence_matching_attempt_count <> 0 or v_row.requirements_checkpoint is null then return v_denied; end if;
  else
    return v_denied;
  end if;
  v_result := public.record_job_evaluation_cycle_attempt(p_evaluation_id,p_lease_token,p_step);
  if v_result ->> 'state' = 'reserved' then
    if p_step = 'requirements' then
      update public.job_requirement_parse_attempts set is_test = true where id = (v_result ->> 'attempt_id')::uuid;
    else
      update public.evidence_matching_attempts set is_test = true where id = (v_result ->> 'attempt_id')::uuid;
    end if;
    if not found then raise exception 'Test attempt missing'; end if;
  end if;
  return v_result;
end;
$$;

revoke all on function public.begin_test_job_evaluation(uuid,text),
  public.reserve_test_job_evaluation_step(uuid,uuid,text), public.reserve_job_evaluation_cycle_attempt(uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.begin_test_job_evaluation(uuid,text),
  public.reserve_test_job_evaluation_step(uuid,uuid,text), public.reserve_job_evaluation_cycle_attempt(uuid,uuid,text)
  to service_role;

-- Standalone switches remain independent in OFF and ON. Lock out TEST
-- even when a stage switch is inconsistent. Exclude test charges from quotas.
create or replace function public.reserve_job_requirement_parse(
  p_user_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_config public.job_requirement_parser_configuration%rowtype;
  v_attempt_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User identifier is required' using errcode = '22023';
  end if;

  perform 1 from public.job_evaluation_configuration where singleton and mode in ('off', 'on') for share;
  if not found then return null; end if;
  select * into v_config
  from public.job_requirement_parser_configuration
  where singleton for share;
  if not found or v_config.mode <> 'on' then
    return null;
  end if;

  -- Serialize reservations per user so concurrent requests cannot exceed the limit.
  perform pg_advisory_xact_lock(hashtextextended('job_requirement_parse:' || p_user_id::text, 0));

  -- Every attempt in the window counts, failed ones included: an attempt row is
  -- only created after preflight, so each one stands for a provider call.
  if (
    select count(*)
    from public.job_requirement_parse_attempts a
    where not a.is_test and a.user_id = p_user_id
      and a.created_at > now() - interval '24 hours'
  ) >= v_config.per_user_daily_limit then
    return null;
  end if;

  if v_config.global_daily_limit is not null then
    -- One global lock while the global count is read and the row inserted, so
    -- concurrent requests from different users cannot pass the cap together.
    perform pg_advisory_xact_lock(hashtextextended('job_requirement_parse:global', 0));
    if (
      select count(*)
      from public.job_requirement_parse_attempts a
      where not a.is_test and a.created_at > now() - interval '24 hours'
    ) >= v_config.global_daily_limit then
      return null;
    end if;
  end if;

  insert into public.job_requirement_parse_attempts (user_id)
  values (p_user_id)
  returning id into v_attempt_id;

  return v_attempt_id;
end;
$$;

create or replace function public.reserve_evidence_matching(
  p_user_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_config public.evidence_matching_configuration%rowtype;
  v_attempt_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User identifier is required' using errcode = '22023';
  end if;

  perform 1 from public.job_evaluation_configuration where singleton and mode in ('off', 'on') for share;
  if not found then return null; end if;
  select * into v_config
  from public.evidence_matching_configuration
  where singleton for share;
  if not found or v_config.mode <> 'on' then
    return null;
  end if;

  -- Serialize reservations per user so concurrent requests cannot exceed the limit.
  perform pg_advisory_xact_lock(hashtextextended('evidence_matching:' || p_user_id::text, 0));

  -- Every attempt in the window counts, failed ones included: an attempt row is
  -- only created after preflight, so each one stands for a provider call.
  if (
    select count(*)
    from public.evidence_matching_attempts a
    where not a.is_test and a.user_id = p_user_id
      and a.created_at > now() - interval '24 hours'
  ) >= v_config.per_user_daily_limit then
    return null;
  end if;

  if v_config.global_daily_limit is not null then
    -- One global lock while the global count is read and the row inserted, so
    -- concurrent requests from different users cannot pass the cap together.
    perform pg_advisory_xact_lock(hashtextextended('evidence_matching:global', 0));
    if (
      select count(*)
      from public.evidence_matching_attempts a
      where not a.is_test and a.created_at > now() - interval '24 hours'
    ) >= v_config.global_daily_limit then
      return null;
    end if;
  end if;

  insert into public.evidence_matching_attempts (user_id)
  values (p_user_id)
  returning id into v_attempt_id;

  return v_attempt_id;
end;
$$;

revoke all on function public.reserve_job_requirement_parse(uuid) from public, anon, authenticated;
revoke all on function public.reserve_evidence_matching(uuid) from public, anon, authenticated;
grant execute on function public.reserve_job_requirement_parse(uuid) to service_role;
grant execute on function public.reserve_evidence_matching(uuid) to service_role;

commit;
