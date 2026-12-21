-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review.
--
-- Depends on (must already be applied):
--   supabase/job_requirement_parser_phase_1_review.sql  (reserve_job_requirement_parse)
--   supabase/evidence_matching_review.sql               (reserve_evidence_matching)
--   supabase/job_evaluation_phase_3_review.sql          (job_evaluations, job_evaluation_daily_usage)
--   supabase/job_evaluation_cost_review.sql             (complete_job_evaluation with estimated_cost_usd)
--
-- Scope: closes two ways to make paid AI calls that no limit counts.
--
--   1. complete_job_evaluation refunded the run's charge on every terminal
--      failure, also after AI calls had been made. A posting that reliably
--      produces unusable AI output could then be retried without end: each
--      run spends up to max_cycle_attempts_per_run calls per step, fails
--      (cycle_attempts_exhausted), is refunded, and re-sending the request
--      starts over with the attempt counts reset. Net quota used: zero.
--      Now: the charge is given back only when no AI attempt was made under
--      it (both attempt counts are 0: kill switch, misconfiguration, a bad
--      request, or a failure on signed-replay input). Otherwise it stays.
--      Every other line is the definition from job_evaluation_cost_review.sql.
--
--   2. reserve_job_requirement_parse / reserve_evidence_matching (the
--      standalone endpoints) counted only reserved and succeeded attempts, so
--      failed attempts, which can still be billed, were free and unlimited.
--      Now every attempt in the rolling 24-hour window counts. The global cap
--      is also checked under a global advisory lock (it was serialized per
--      user only, so different users could pass it together).
--      Signatures, grants, and every other line are unchanged.
--
-- Note: attempt rows created by evaluation runs sit in the same tables, so
-- with (2) a run's failed attempts also count toward the standalone endpoints'
-- rolling 24-hour limits (succeeded ones already did).
--
-- BEFORE APPLYING, compare each live definition with the file it copies;
-- stop if they differ in anything but whitespace:
--   select pg_get_functiondef('public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer)'::regprocedure);
--     -> job_evaluation_cost_review.sql
--   select pg_get_functiondef('public.reserve_job_requirement_parse(uuid)'::regprocedure);
--     -> job_requirement_parser_phase_1_review.sql
--   select pg_get_functiondef('public.reserve_evidence_matching(uuid)'::regprocedure);
--     -> evidence_matching_review.sql
--
-- Rollback: re-run the three create or replace statements from the files above
-- (complete_job_evaluation from job_evaluation_cost_review.sql). No data changes.

begin;

-- ---------------------------------------------------------------------------
-- 1. complete_job_evaluation: refund only when no AI attempt was made.
-- ---------------------------------------------------------------------------
create or replace function public.complete_job_evaluation(
  p_evaluation_id uuid,
  p_lease_token uuid,
  p_status text,
  p_outcome text,
  p_failed_stage text,
  p_validation_error_codes text[],
  p_language text,
  p_job_description_sha256 text,
  p_requirements_source text,
  p_evidence_source text,
  p_requirement_count integer,
  p_evidence_count integer,
  p_result jsonb,
  p_latency_ms integer
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.job_evaluations%rowtype;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_status is null or p_status not in ('succeeded', 'failed', 'interrupted') then
    raise exception 'Unknown completion status' using errcode = '22023';
  end if;
  if p_status = 'succeeded' and (p_result is null or jsonb_typeof(p_result) <> 'object') then
    raise exception 'A succeeded run needs a result' using errcode = '22023';
  end if;

  select * into v_row
  from public.job_evaluations e
  where e.id = p_evaluation_id
    and e.status = 'reserved'
    and e.lease_token = p_lease_token
  for update;
  if not found then
    return false;
  end if;

  if p_status = 'succeeded' and (v_row.requirements_checkpoint is null or v_row.evidence_checkpoint is null) then
    raise exception 'A succeeded run needs both checkpoints' using errcode = '22023';
  end if;

  -- Terminal failure: give the charge back (same counters begin_job_evaluation charged),
  -- but only when no AI attempt was made under this charge. Once a provider call
  -- has been made the spend is real, and the charge stays.
  if p_status = 'failed' and v_row.quota_charged
     and v_row.requirement_parse_attempt_count = 0 and v_row.evidence_matching_attempt_count = 0 then
    update public.job_evaluation_daily_usage
    set run_count = greatest(run_count - 1, 0)
    where usage_day = v_row.quota_day
      and scope_key in ('global', 'user:' || v_row.user_id::text);
  end if;

  v_result := case when p_status = 'succeeded' then p_result else null end;

  update public.job_evaluations
  set status = case p_status when 'succeeded' then 'succeeded' when 'failed' then 'failed' else 'reserved' end,
      outcome = p_outcome,
      failed_stage = case when p_status = 'succeeded' then null else p_failed_stage end,
      validation_error_codes = coalesce(p_validation_error_codes, '{}'),
      language = p_language,
      job_description_sha256 = p_job_description_sha256,
      requirements_source = coalesce(p_requirements_source, requirements_source),
      evidence_source = coalesce(p_evidence_source, evidence_source),
      requirement_count = coalesce(p_requirement_count, requirement_count),
      evidence_count = coalesce(p_evidence_count, evidence_count),
      result = v_result,
      contract_version = v_result ->> 'contractVersion',
      policy_version = v_result #>> '{policy,version}',
      decision = v_result #>> '{decision,decision}',
      eligibility_status = v_result #>> '{eligibility,status}',
      fit_score = (v_result #>> '{fit,score}')::integer,
      competitiveness_score = (v_result #>> '{competitiveness,score}')::integer,
      readiness_status = v_result #>> '{readiness,status}',
      screening_status = v_result #>> '{screeningAssessment,status}',
      -- Tokens were written by the checkpoints; a failed run's spend is costed too.
      estimated_cost_usd = public.job_evaluation_estimated_cost_usd(parse_input_tokens, parse_output_tokens, parse_provider_model, matching_input_tokens, matching_output_tokens, matching_provider_model),
      quota_charged = case when p_status = 'failed' and v_row.requirement_parse_attempt_count = 0 and v_row.evidence_matching_attempt_count = 0 then false else quota_charged end,
      lease_token = null,
      lease_expires_at = null,
      latency_ms = p_latency_ms,
      updated_at = now(),
      completed_at = case when p_status = 'interrupted' then null else now() end
  where id = p_evaluation_id;

  return true;
end;
$$;

revoke all on function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer) from public, anon, authenticated;
grant execute on function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Standalone Cycle 1 / Cycle 2 limits: failed attempts count; atomic global cap.
-- ---------------------------------------------------------------------------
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
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User identifier is required' using errcode = '22023';
  end if;

  select * into v_config
  from public.job_requirement_parser_configuration
  where singleton;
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
    where a.user_id = p_user_id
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
      where a.created_at > now() - interval '24 hours'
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
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User identifier is required' using errcode = '22023';
  end if;

  select * into v_config
  from public.evidence_matching_configuration
  where singleton;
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
    where a.user_id = p_user_id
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
      where a.created_at > now() - interval '24 hours'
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
