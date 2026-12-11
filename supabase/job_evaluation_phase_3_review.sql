-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review. Required by the evaluate-job-fit Edge Function
-- (supabase/functions/_shared/evaluationPipelineSupabase.ts).
--
-- Depends on (apply and review those first):
--   supabase/job_requirement_parser_phase_1_review.sql  (job_requirement_parse_attempts)
--   supabase/evidence_matching_review.sql               (evidence_matching_attempts)
--
-- Scope: configuration, per-user quota, and one row per evaluation run with its
-- deterministic Cycle 3 result, links to the Cycle 1 / Cycle 2 attempt rows,
-- and token usage for future metering.
--
-- Stored: the evaluation result (the user's own data: requirement ids, gap notes,
-- verbatim excerpts of their own profile, the posting snippets it cites).
-- NOT stored: the job description (only its SHA-256), the career profile, or
-- any provider prompt / raw provider output.
--
-- Access model:
-- - A user can SELECT only their own rows (RLS: auth.uid() = user_id), and only
--   the user-facing columns (column grant): internal validation codes, token
--   usage, cost, models, and latency stay service-role only.
-- - No INSERT / UPDATE / DELETE for anon or authenticated. Runs are written only
--   by the Edge Function (service role) through the two RPCs below. A client
--   INSERT policy would let a user store a self-authored "evaluation" that was
--   never produced by the pipeline; the backend stays the only writer.
--
-- Rollback (deletes stored evaluation results):
--   drop function public.complete_job_evaluation(uuid, boolean, text, text, text[], text, text, text, text, uuid, uuid, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text, text, integer);
--   drop function public.reserve_job_evaluation(uuid);
--   drop table public.job_evaluations;
--   drop table public.job_evaluation_configuration;

begin;

create table if not exists public.job_evaluation_configuration (
  singleton boolean primary key default true check (singleton),
  -- Ships OFF. Turning it on is an explicit decision. Cycle 1 and Cycle 2 keep
  -- their own switches; both must also be on for runs that call the AI.
  mode text not null default 'off' check (mode in ('off', 'on')),
  support_operation_timeout_ms integer not null default 1500 check (support_operation_timeout_ms between 100 and 5000),
  per_user_daily_limit integer not null default 20 check (per_user_daily_limit between 0 and 1000),
  global_daily_limit integer check (global_daily_limit is null or global_daily_limit >= 0),
  updated_at timestamptz not null default now()
);

insert into public.job_evaluation_configuration (singleton)
values (true)
on conflict (singleton) do nothing;

create table if not exists public.job_evaluations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'reserved' check (status in ('reserved', 'succeeded', 'failed')),
  outcome text check (outcome is null or outcome ~ '^[a-z_]{1,64}$'),
  failed_stage text check (failed_stage is null or failed_stage in ('request', 'pipeline', 'requirements', 'evidence', 'evaluation')),
  validation_error_codes text[] not null default '{}'
    check (cardinality(validation_error_codes) <= 20),
  language text check (language is null or language in ('ar', 'en')),
  job_description_sha256 text check (job_description_sha256 is null or job_description_sha256 ~ '^[0-9a-f]{64}$'),

  -- Provenance: client_supplied means a round-tripped earlier result, re-validated
  -- by the contracts (verbatim snippets / excerpts, re-derived periods and years)
  -- but not re-judged by the AI. Consumers that need server-judged matches must
  -- filter on evidence_source = 'server_matched'.
  requirements_source text check (requirements_source is null or requirements_source in ('server_parsed', 'client_supplied')),
  evidence_source text check (evidence_source is null or evidence_source in ('server_matched', 'client_supplied')),
  job_requirement_parse_attempt_id uuid references public.job_requirement_parse_attempts(id) on delete set null,
  evidence_matching_attempt_id uuid references public.evidence_matching_attempts(id) on delete set null,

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

  -- Usage metadata for future metering. Per step, as reported by the provider.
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

  created_at timestamptz not null default now(),
  completed_at timestamptz,

  constraint job_evaluations_result_iff_succeeded check ((status = 'succeeded') = (result is not null)),
  constraint job_evaluations_failed_stage_iff_failed check ((status = 'failed') = (failed_stage is not null))
);

create index if not exists job_evaluations_user_created_idx
  on public.job_evaluations (user_id, created_at desc);
create index if not exists job_evaluations_created_idx
  on public.job_evaluations (created_at desc);
create index if not exists job_evaluations_user_posting_idx
  on public.job_evaluations (user_id, job_description_sha256);

alter table public.job_evaluation_configuration enable row level security;
alter table public.job_evaluations enable row level security;
revoke all on table public.job_evaluation_configuration from public, anon, authenticated;
revoke all on table public.job_evaluations from public, anon, authenticated;
grant select on table public.job_evaluation_configuration to service_role;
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

-- Reserves one run, or returns null when a limit is reached. Reserved and
-- succeeded runs in the last 24 hours count; failed (released) ones do not.
create or replace function public.reserve_job_evaluation(
  p_user_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_config public.job_evaluation_configuration%rowtype;
  v_evaluation_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User identifier is required' using errcode = '22023';
  end if;

  select * into v_config
  from public.job_evaluation_configuration
  where singleton;
  if not found or v_config.mode <> 'on' then
    return null;
  end if;

  -- Serialize reservations per user so concurrent requests cannot exceed the limit.
  perform pg_advisory_xact_lock(hashtextextended('job_evaluation:' || p_user_id::text, 0));

  if (
    select count(*)
    from public.job_evaluations e
    where e.user_id = p_user_id
      and e.status in ('reserved', 'succeeded')
      and e.created_at > now() - interval '24 hours'
  ) >= v_config.per_user_daily_limit then
    return null;
  end if;

  if v_config.global_daily_limit is not null and (
    select count(*)
    from public.job_evaluations e
    where e.status in ('reserved', 'succeeded')
      and e.created_at > now() - interval '24 hours'
  ) >= v_config.global_daily_limit then
    return null;
  end if;

  insert into public.job_evaluations (user_id)
  values (p_user_id)
  returning id into v_evaluation_id;

  return v_evaluation_id;
end;
$$;

-- Completes a reserved run exactly once. Linked attempt rows must belong to the
-- same user. Summary columns are derived from the result, never passed separately.
create or replace function public.complete_job_evaluation(
  p_evaluation_id uuid,
  p_succeeded boolean,
  p_outcome text,
  p_failed_stage text,
  p_validation_error_codes text[],
  p_language text,
  p_job_description_sha256 text,
  p_requirements_source text,
  p_evidence_source text,
  p_job_requirement_parse_attempt_id uuid,
  p_evidence_matching_attempt_id uuid,
  p_requirement_count integer,
  p_evidence_count integer,
  p_result jsonb,
  p_parse_input_tokens integer,
  p_parse_output_tokens integer,
  p_parse_total_tokens integer,
  p_matching_input_tokens integer,
  p_matching_output_tokens integer,
  p_matching_total_tokens integer,
  p_parse_provider_model text,
  p_matching_provider_model text,
  p_latency_ms integer
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user_id uuid;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  select e.user_id into v_user_id
  from public.job_evaluations e
  where e.id = p_evaluation_id
    and e.status = 'reserved'
  for update;
  if not found then
    return false;
  end if;

  if p_job_requirement_parse_attempt_id is not null and not exists (
    select 1 from public.job_requirement_parse_attempts a
    where a.id = p_job_requirement_parse_attempt_id and a.user_id = v_user_id
  ) then
    raise exception 'Linked requirement parse attempt does not belong to this user' using errcode = '22023';
  end if;

  if p_evidence_matching_attempt_id is not null and not exists (
    select 1 from public.evidence_matching_attempts a
    where a.id = p_evidence_matching_attempt_id and a.user_id = v_user_id
  ) then
    raise exception 'Linked evidence matching attempt does not belong to this user' using errcode = '22023';
  end if;

  v_result := case when p_succeeded then p_result else null end;

  update public.job_evaluations
  set status = case when p_succeeded then 'succeeded' else 'failed' end,
      outcome = p_outcome,
      failed_stage = case when p_succeeded then null else p_failed_stage end,
      validation_error_codes = coalesce(p_validation_error_codes, '{}'),
      language = p_language,
      job_description_sha256 = p_job_description_sha256,
      requirements_source = p_requirements_source,
      evidence_source = p_evidence_source,
      job_requirement_parse_attempt_id = p_job_requirement_parse_attempt_id,
      evidence_matching_attempt_id = p_evidence_matching_attempt_id,
      requirement_count = p_requirement_count,
      evidence_count = p_evidence_count,
      result = v_result,
      contract_version = v_result ->> 'contractVersion',
      policy_version = v_result #>> '{policy,version}',
      decision = v_result #>> '{decision,decision}',
      eligibility_status = v_result #>> '{eligibility,status}',
      fit_score = (v_result #>> '{fit,score}')::integer,
      competitiveness_score = (v_result #>> '{competitiveness,score}')::integer,
      readiness_status = v_result #>> '{readiness,status}',
      screening_status = v_result #>> '{screeningAssessment,status}',
      parse_input_tokens = p_parse_input_tokens,
      parse_output_tokens = p_parse_output_tokens,
      parse_total_tokens = p_parse_total_tokens,
      matching_input_tokens = p_matching_input_tokens,
      matching_output_tokens = p_matching_output_tokens,
      matching_total_tokens = p_matching_total_tokens,
      parse_provider_model = p_parse_provider_model,
      matching_provider_model = p_matching_provider_model,
      latency_ms = p_latency_ms,
      completed_at = now()
  where id = p_evaluation_id
    and status = 'reserved';

  return found;
end;
$$;

revoke all on function public.reserve_job_evaluation(uuid) from public, anon, authenticated;
revoke all on function public.complete_job_evaluation(
  uuid, boolean, text, text, text[], text, text, text, text, uuid, uuid, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text, text, integer
) from public, anon, authenticated;
grant execute on function public.reserve_job_evaluation(uuid) to service_role;
grant execute on function public.complete_job_evaluation(
  uuid, boolean, text, text, text[], text, text, text, text, uuid, uuid, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text, text, integer
) to service_role;

commit;
