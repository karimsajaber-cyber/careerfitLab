-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review. Required by the evaluate-job-fit Edge Function
-- (supabase/functions/_shared/evaluationPipelineSupabase.ts).
--
-- Depends on (apply and review those first):
--   supabase/job_requirement_parser_phase_1_review.sql  (job_requirement_parse_attempts)
--   supabase/evidence_matching_review.sql               (evidence_matching_attempts)
--
-- Scope: configuration, an atomic daily quota, and one row per evaluation run
-- (keyed by a deterministic request key) with its Cycle 1 / Cycle 2
-- checkpoints, its deterministic Cycle 3 result, links to the Cycle 1 / 2
-- attempt rows, and token usage for future metering.
--
-- Daily limits — single source of truth:
-- - per_user_daily_limit and global_daily_limit in job_evaluation_configuration
--   are the ONLY limits on pipeline runs. They are enforced only by
--   begin_job_evaluation, atomically, per UTC calendar day, on counter rows in
--   job_evaluation_daily_usage (conditional upsert: concurrent requests cannot
--   race past either cap). The Edge Function holds no limit of its own.
-- - One run = one charge. A run that is resumed (after a retryable failure) or
--   returned as already completed is never charged again. A run that fails for
--   good is released (its charge is given back).
-- - AI attempts inside a run are registered here (reserve_job_evaluation_cycle_attempt),
--   capped by max_cycle_attempts_per_run, and do NOT go through
--   reserve_job_requirement_parse / reserve_evidence_matching: the standalone
--   Cycle 1 / 2 quotas apply only to the standalone endpoints. (The attempt
--   rows a run creates still sit in those tables for telemetry, so they also
--   count toward the standalone endpoints' rolling 24-hour limits.)
--
-- Stored: the evaluation result and the run's Cycle 1 / 2 outputs (checkpoints)
-- — the user's own data: requirement texts and posting snippets, verbatim
-- excerpts of their own profile, gap notes. NOT stored: the full job
-- description (only its SHA-256), the career profile, or provider prompts /
-- raw provider output.
--
-- Access model:
-- - A user can SELECT only their own rows (RLS: auth.uid() = user_id), and only
--   the user-facing columns (column grant). Request keys, lease tokens, quota
--   state, checkpoints, validation codes, token usage, cost, models, and latency
--   stay service-role only. The configuration and usage tables are service-role only.
-- - No INSERT / UPDATE / DELETE for anon or authenticated. Runs are written only
--   by the Edge Function (service role) through the RPCs below; a client write
--   policy would let a user store an "evaluation" the pipeline never produced.
-- - Every write to a run requires the lease token issued by begin_job_evaluation,
--   so a stale or concurrent request cannot overwrite a run it does not hold.
--
-- Rollback (deletes stored evaluation results and today's usage counters):
--   drop function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer);
--   drop function public.save_job_evaluation_checkpoint(uuid, uuid, text, jsonb, text, uuid, integer, integer, integer, text);
--   drop function public.reserve_job_evaluation_cycle_attempt(uuid, uuid, text);
--   drop function public.begin_job_evaluation(uuid, text);
--   drop table public.job_evaluations;
--   drop table public.job_evaluation_daily_usage;
--   drop table public.job_evaluation_configuration;

begin;

create table if not exists public.job_evaluation_configuration (
  singleton boolean primary key default true check (singleton),
  -- Ships OFF. Turning it on is an explicit decision. Cycle 1 and Cycle 2 keep
  -- their own switches; both must also be on for runs that call the AI.
  mode text not null default 'off' check (mode in ('off', 'on')),
  support_operation_timeout_ms integer not null default 1500 check (support_operation_timeout_ms between 100 and 5000),
  -- Longer than one full run (Cycle 1 + Cycle 2 time limits + overhead).
  lease_seconds integer not null default 240 check (lease_seconds between 30 and 900),
  -- AI attempts per step within one run (first try + retries of a resumed run).
  max_cycle_attempts_per_run integer not null default 3 check (max_cycle_attempts_per_run between 1 and 10),
  -- The daily limits (UTC day). The only limits on pipeline runs.
  per_user_daily_limit integer not null default 20 check (per_user_daily_limit between 0 and 1000),
  global_daily_limit integer check (global_daily_limit is null or global_daily_limit >= 0),
  updated_at timestamptz not null default now()
);

insert into public.job_evaluation_configuration (singleton)
values (true)
on conflict (singleton) do nothing;

-- Atomic daily counters: one 'global' row and one 'user:<uuid>' row per UTC day.
create table if not exists public.job_evaluation_daily_usage (
  usage_day date not null,
  scope_key text not null check (scope_key = 'global' or scope_key ~ '^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  run_count integer not null default 0 check (run_count >= 0),
  primary key (usage_day, scope_key)
);

create table if not exists public.job_evaluations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- SHA-256 of the canonical request (user, posting hash, profile hash, language,
  -- form, replayed payload hashes, policy version, optional client idempotencyKey).
  request_key text not null check (request_key ~ '^[0-9a-f]{64}$'),
  -- reserved = in progress, or interrupted and resumable (still charged).
  status text not null default 'reserved' check (status in ('reserved', 'succeeded', 'failed')),
  outcome text check (outcome is null or outcome ~ '^[a-z_]{1,64}$'),
  failed_stage text check (failed_stage is null or failed_stage in ('request', 'pipeline', 'requirements', 'evidence', 'evaluation')),
  validation_error_codes text[] not null default '{}'
    check (cardinality(validation_error_codes) <= 20),
  language text check (language is null or language in ('ar', 'en')),
  job_description_sha256 text check (job_description_sha256 is null or job_description_sha256 ~ '^[0-9a-f]{64}$'),

  -- Provenance. signed_replay = a payload this server produced and signed
  -- earlier (HMAC verified), sent back by the client to skip a paid AI step.
  requirements_source text check (requirements_source is null or requirements_source in ('server_parsed', 'signed_replay')),
  evidence_source text check (evidence_source is null or evidence_source in ('server_matched', 'signed_replay')),
  job_requirement_parse_attempt_id uuid references public.job_requirement_parse_attempts(id) on delete set null,
  evidence_matching_attempt_id uuid references public.evidence_matching_attempts(id) on delete set null,
  requirement_parse_attempt_count integer not null default 0 check (requirement_parse_attempt_count >= 0),
  evidence_matching_attempt_count integer not null default 0 check (evidence_matching_attempt_count >= 0),

  -- Checkpoints: a resumed run continues from here without repeating AI work.
  requirements_checkpoint jsonb check (requirements_checkpoint is null or jsonb_typeof(requirements_checkpoint) = 'object'),
  evidence_checkpoint jsonb check (evidence_checkpoint is null or jsonb_typeof(evidence_checkpoint) = 'object'),

  requirement_count integer check (requirement_count is null or requirement_count >= 0),
  evidence_count integer check (evidence_count is null or evidence_count >= 0),

  -- Summary columns, derived from result inside complete_job_evaluation.
  contract_version text,
  policy_version text,
  decision text check (decision is null or decision in ('APPLY_NOW', 'APPLY_WITH_CONDITIONS', 'IMPROVE_FIRST', 'DO_NOT_APPLY')),
  eligibility_status text check (eligibility_status is null or eligibility_status in ('ELIGIBLE', 'UNRESOLVED_CONDITIONS', 'INELIGIBLE')),
  fit_score integer check (fit_score is null or fit_score between 0 and 100),
  competitiveness_score integer check (competitiveness_score is null or competitiveness_score between 0 and 100),
  readiness_status text check (readiness_status is null or readiness_status in ('READY_NOW', 'NEEDS_TARGETED_PREP', 'SIGNIFICANT_GAPS', 'BLOCKED')),
  screening_status text check (screening_status is null or screening_status in ('LIKELY_PASS', 'AT_RISK', 'LIKELY_FILTERED', 'UNKNOWN')),
  -- The full Cycle 3 EvaluationDecisionResult (evaluation-decision.v1).
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),

  -- Usage metadata for future metering: the checkpointed (successful) AI step of each cycle.
  parse_input_tokens integer check (parse_input_tokens is null or parse_input_tokens >= 0),
  parse_output_tokens integer check (parse_output_tokens is null or parse_output_tokens >= 0),
  parse_total_tokens integer check (parse_total_tokens is null or parse_total_tokens >= 0),
  matching_input_tokens integer check (matching_input_tokens is null or matching_input_tokens >= 0),
  matching_output_tokens integer check (matching_output_tokens is null or matching_output_tokens >= 0),
  matching_total_tokens integer check (matching_total_tokens is null or matching_total_tokens >= 0),
  total_tokens integer generated always as (
    case
      when parse_total_tokens is null and matching_total_tokens is null then null
      else coalesce(parse_total_tokens, 0) + coalesce(matching_total_tokens, 0)
    end
  ) stored,
  parse_provider_model text,
  matching_provider_model text,
  -- Filled by a future metering job from a reviewed price table; never by the client.
  estimated_cost_usd numeric(12, 6) check (estimated_cost_usd is null or estimated_cost_usd >= 0),
  latency_ms integer check (latency_ms is null or latency_ms >= 0),

  -- Quota and lease state (service-role only).
  quota_day date,
  quota_charged boolean not null default false,
  lease_token uuid,
  lease_expires_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,

  constraint job_evaluations_user_request_key unique (user_id, request_key),
  constraint job_evaluations_result_iff_succeeded check ((status = 'succeeded') = (result is not null)),
  constraint job_evaluations_failed_has_stage check (status <> 'failed' or failed_stage is not null),
  constraint job_evaluations_succeeded_has_no_stage check (status <> 'succeeded' or failed_stage is null),
  constraint job_evaluations_charge_has_day check (not quota_charged or quota_day is not null),
  constraint job_evaluations_lease_only_while_reserved check (status = 'reserved' or lease_token is null)
);

create index if not exists job_evaluations_user_created_idx
  on public.job_evaluations (user_id, created_at desc);
create index if not exists job_evaluations_created_idx
  on public.job_evaluations (created_at desc);
create index if not exists job_evaluations_user_posting_idx
  on public.job_evaluations (user_id, job_description_sha256);

alter table public.job_evaluation_configuration enable row level security;
alter table public.job_evaluation_daily_usage enable row level security;
alter table public.job_evaluations enable row level security;
revoke all on table public.job_evaluation_configuration from public, anon, authenticated;
revoke all on table public.job_evaluation_daily_usage from public, anon, authenticated;
revoke all on table public.job_evaluations from public, anon, authenticated;
grant select on table public.job_evaluation_configuration to service_role;
grant select on table public.job_evaluation_daily_usage to service_role;
grant select on table public.job_evaluations to service_role;

-- Users read their own evaluations: user-facing columns only.
grant select (
  id, user_id, status, outcome, failed_stage, language, job_description_sha256,
  requirements_source, evidence_source, job_requirement_parse_attempt_id, evidence_matching_attempt_id,
  requirement_count, evidence_count, contract_version, policy_version,
  decision, eligibility_status, fit_score, competitiveness_score, readiness_status, screening_status,
  result, created_at, completed_at
) on table public.job_evaluations to authenticated;

drop policy if exists job_evaluations_select_own on public.job_evaluations;
create policy job_evaluations_select_own
  on public.job_evaluations
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- begin_job_evaluation: the single entry point for a run. Atomically returns
--   completed   — the stored result (no charge, no lease);
--   in_progress — another request holds the lease;
--   resumed     — an interrupted run, new lease, NO new charge;
--   started     — a new run (or a released one starting over), charged once;
--   quota_exceeded / disabled.
-- ---------------------------------------------------------------------------
create or replace function public.begin_job_evaluation(
  p_user_id uuid,
  p_request_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_config public.job_evaluation_configuration%rowtype;
  v_row public.job_evaluations%rowtype;
  v_exists boolean;
  v_day date := (now() at time zone 'utc')::date;
  v_token uuid := gen_random_uuid();
  v_lease_until timestamptz;
  v_user_count integer;
  v_global_count integer;
  v_evaluation_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null or p_request_key is null or p_request_key !~ '^[0-9a-f]{64}$' then
    raise exception 'User identifier and request key are required' using errcode = '22023';
  end if;

  select * into v_config
  from public.job_evaluation_configuration
  where singleton;
  if not found or v_config.mode <> 'on' then
    return jsonb_build_object('state', 'disabled');
  end if;
  v_lease_until := now() + make_interval(secs => v_config.lease_seconds);

  -- One creator and one lease holder per (user, request key).
  perform pg_advisory_xact_lock(hashtextextended('job_evaluation:' || p_user_id::text || ':' || p_request_key, 0));

  select * into v_row
  from public.job_evaluations e
  where e.user_id = p_user_id
    and e.request_key = p_request_key
  for update;
  v_exists := found;

  if v_exists and v_row.status = 'succeeded' then
    return jsonb_build_object(
      'state', 'completed',
      'evaluation_id', v_row.id,
      'result', v_row.result,
      'requirements_checkpoint', v_row.requirements_checkpoint,
      'evidence_checkpoint', v_row.evidence_checkpoint
    );
  end if;

  if v_exists and v_row.status = 'reserved' then
    if v_row.lease_expires_at is not null and v_row.lease_expires_at > now() then
      return jsonb_build_object('state', 'in_progress');
    end if;
    update public.job_evaluations
    set lease_token = v_token,
        lease_expires_at = v_lease_until,
        updated_at = now()
    where id = v_row.id;
    return jsonb_build_object(
      'state', 'resumed',
      'evaluation_id', v_row.id,
      'lease_token', v_token,
      'requirements_checkpoint', v_row.requirements_checkpoint,
      'evidence_checkpoint', v_row.evidence_checkpoint
    );
  end if;

  -- A new run, or a failed (released) run starting over: charge exactly once.
  if v_config.per_user_daily_limit <= 0 or coalesce(v_config.global_daily_limit, 1) <= 0 then
    return jsonb_build_object('state', 'quota_exceeded');
  end if;

  -- Conditional upserts: the row lock taken by ON CONFLICT DO UPDATE makes the
  -- check and the increment one atomic step, so concurrent requests serialize
  -- on the counter row and none can pass a cap. No row returned = cap reached.
  insert into public.job_evaluation_daily_usage as u (usage_day, scope_key, run_count)
  values (v_day, 'user:' || p_user_id::text, 1)
  on conflict (usage_day, scope_key) do update
    set run_count = u.run_count + 1
    where u.run_count < v_config.per_user_daily_limit
  returning u.run_count into v_user_count;
  if v_user_count is null then
    return jsonb_build_object('state', 'quota_exceeded');
  end if;

  insert into public.job_evaluation_daily_usage as u (usage_day, scope_key, run_count)
  values (v_day, 'global', 1)
  on conflict (usage_day, scope_key) do update
    set run_count = u.run_count + 1
    where v_config.global_daily_limit is null or u.run_count < v_config.global_daily_limit
  returning u.run_count into v_global_count;
  if v_global_count is null then
    -- Give back the user increment. This transaction still holds that row's
    -- lock, so no other request ever saw the intermediate value.
    update public.job_evaluation_daily_usage
    set run_count = run_count - 1
    where usage_day = v_day
      and scope_key = 'user:' || p_user_id::text;
    return jsonb_build_object('state', 'quota_exceeded');
  end if;

  if v_exists then
    -- Released run starting over: keep its checkpoints (no repeated AI work), fresh attempt caps.
    update public.job_evaluations
    set status = 'reserved',
        outcome = null,
        failed_stage = null,
        validation_error_codes = '{}',
        requirement_parse_attempt_count = 0,
        evidence_matching_attempt_count = 0,
        quota_day = v_day,
        quota_charged = true,
        lease_token = v_token,
        lease_expires_at = v_lease_until,
        updated_at = now(),
        completed_at = null
    where id = v_row.id;
    return jsonb_build_object(
      'state', 'started',
      'evaluation_id', v_row.id,
      'lease_token', v_token,
      'requirements_checkpoint', v_row.requirements_checkpoint,
      'evidence_checkpoint', v_row.evidence_checkpoint
    );
  end if;

  insert into public.job_evaluations (user_id, request_key, quota_day, quota_charged, lease_token, lease_expires_at)
  values (p_user_id, p_request_key, v_day, true, v_token, v_lease_until)
  returning id into v_evaluation_id;

  return jsonb_build_object(
    'state', 'started',
    'evaluation_id', v_evaluation_id,
    'lease_token', v_token,
    'requirements_checkpoint', null,
    'evidence_checkpoint', null
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- reserve_job_evaluation_cycle_attempt: registers one AI attempt for a step of
-- a run the caller holds, within max_cycle_attempts_per_run, and creates the
-- Cycle 1 / Cycle 2 attempt row (completed later by the existing
-- complete_job_requirement_parse / complete_evidence_matching).
-- ---------------------------------------------------------------------------
create or replace function public.reserve_job_evaluation_cycle_attempt(
  p_evaluation_id uuid,
  p_lease_token uuid,
  p_step text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_max integer;
  v_row public.job_evaluations%rowtype;
  v_attempt_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_step is null or p_step not in ('requirements', 'evidence') then
    raise exception 'Unknown step' using errcode = '22023';
  end if;

  select c.max_cycle_attempts_per_run into v_max
  from public.job_evaluation_configuration c
  where c.singleton;
  if not found then
    raise exception 'Job evaluation configuration missing';
  end if;

  select * into v_row
  from public.job_evaluations e
  where e.id = p_evaluation_id
  for update;
  if not found or v_row.status <> 'reserved' or v_row.lease_token is distinct from p_lease_token then
    return jsonb_build_object('state', 'lease_lost');
  end if;

  if p_step = 'requirements' then
    if v_row.requirement_parse_attempt_count >= v_max then
      return jsonb_build_object('state', 'exhausted');
    end if;
    update public.job_evaluations
    set requirement_parse_attempt_count = requirement_parse_attempt_count + 1,
        updated_at = now()
    where id = v_row.id;
    insert into public.job_requirement_parse_attempts (user_id)
    values (v_row.user_id)
    returning id into v_attempt_id;
  else
    if v_row.evidence_matching_attempt_count >= v_max then
      return jsonb_build_object('state', 'exhausted');
    end if;
    update public.job_evaluations
    set evidence_matching_attempt_count = evidence_matching_attempt_count + 1,
        updated_at = now()
    where id = v_row.id;
    insert into public.evidence_matching_attempts (user_id)
    values (v_row.user_id)
    returning id into v_attempt_id;
  end if;

  return jsonb_build_object('state', 'reserved', 'attempt_id', v_attempt_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- save_job_evaluation_checkpoint: stores a completed step's output. Returns
-- false when the caller does not hold the run (lease lost / not in progress).
-- New requirements invalidate any earlier evidence checkpoint.
-- ---------------------------------------------------------------------------
create or replace function public.save_job_evaluation_checkpoint(
  p_evaluation_id uuid,
  p_lease_token uuid,
  p_step text,
  p_payload jsonb,
  p_source text,
  p_attempt_id uuid,
  p_input_tokens integer,
  p_output_tokens integer,
  p_total_tokens integer,
  p_provider_model text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_step is null or p_step not in ('requirements', 'evidence') then
    raise exception 'Unknown step' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Checkpoint payload must be an object' using errcode = '22023';
  end if;

  select e.user_id into v_user_id
  from public.job_evaluations e
  where e.id = p_evaluation_id
    and e.status = 'reserved'
    and e.lease_token = p_lease_token
  for update;
  if not found then
    return false;
  end if;

  if p_step = 'requirements' then
    if p_attempt_id is not null and not exists (
      select 1 from public.job_requirement_parse_attempts a
      where a.id = p_attempt_id and a.user_id = v_user_id
    ) then
      raise exception 'Linked requirement parse attempt does not belong to this user' using errcode = '22023';
    end if;
    update public.job_evaluations
    set requirements_checkpoint = p_payload,
        requirements_source = p_source,
        job_requirement_parse_attempt_id = p_attempt_id,
        parse_input_tokens = p_input_tokens,
        parse_output_tokens = p_output_tokens,
        parse_total_tokens = p_total_tokens,
        parse_provider_model = p_provider_model,
        evidence_checkpoint = null,
        evidence_source = null,
        updated_at = now()
    where id = p_evaluation_id;
  else
    if p_attempt_id is not null and not exists (
      select 1 from public.evidence_matching_attempts a
      where a.id = p_attempt_id and a.user_id = v_user_id
    ) then
      raise exception 'Linked evidence matching attempt does not belong to this user' using errcode = '22023';
    end if;
    update public.job_evaluations
    set evidence_checkpoint = p_payload,
        evidence_source = p_source,
        evidence_matching_attempt_id = p_attempt_id,
        matching_input_tokens = p_input_tokens,
        matching_output_tokens = p_output_tokens,
        matching_total_tokens = p_total_tokens,
        matching_provider_model = p_provider_model,
        updated_at = now()
    where id = p_evaluation_id;
  end if;

  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- complete_job_evaluation: ends the caller's hold on a run.
--   succeeded   — stores the result (both checkpoints must exist);
--   failed      — terminal: releases the daily charge;
--   interrupted — retryable: keeps the charge and checkpoints, frees the lease.
-- Returns false when the caller does not hold the run.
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

  -- Terminal failure: give the charge back (same counters begin_job_evaluation charged).
  if p_status = 'failed' and v_row.quota_charged then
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
      quota_charged = case when p_status = 'failed' then false else quota_charged end,
      lease_token = null,
      lease_expires_at = null,
      latency_ms = p_latency_ms,
      updated_at = now(),
      completed_at = case when p_status = 'interrupted' then null else now() end
  where id = p_evaluation_id;

  return true;
end;
$$;

revoke all on function public.begin_job_evaluation(uuid, text) from public, anon, authenticated;
revoke all on function public.reserve_job_evaluation_cycle_attempt(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.save_job_evaluation_checkpoint(uuid, uuid, text, jsonb, text, uuid, integer, integer, integer, text) from public, anon, authenticated;
revoke all on function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer) from public, anon, authenticated;
grant execute on function public.begin_job_evaluation(uuid, text) to service_role;
grant execute on function public.reserve_job_evaluation_cycle_attempt(uuid, uuid, text) to service_role;
grant execute on function public.save_job_evaluation_checkpoint(uuid, uuid, text, jsonb, text, uuid, integer, integer, integer, text) to service_role;
grant execute on function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer) to service_role;

commit;
