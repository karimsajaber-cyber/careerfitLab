-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review.
--
-- Depends on (must already be applied):
--   supabase/job_evaluation_phase_3_review.sql  (job_evaluations, complete_job_evaluation)
--
-- Scope: fills job_evaluations.estimated_cost_usd, the column the phase 3 file
-- reserved for "a future metering job from a reviewed price table".
--   1. public.ai_model_prices: a reviewed USD price per million tokens, per model
--      id exactly as the provider configuration stores it (provider_model).
--   2. public.job_evaluation_estimated_cost_usd(...): the cost of one evaluation's
--      checkpointed AI steps from their stored token counts.
--   3. public.complete_job_evaluation: unchanged signature and grants; its final
--      update now also sets estimated_cost_usd. Every other line is identical to
--      the phase 3 definition.
--
-- Cost rules (an estimate, never billing):
--   - A step with no stored tokens (a signed replay, or a run that never reached
--     it) adds nothing.
--   - A step with tokens whose model has no price row makes the whole cost null:
--     an unknown price is never guessed as 0.
--   - No step with tokens -> null, matching job_evaluations.total_tokens.
--   - Output tokens include reasoning tokens; providers bill them as output.
--   - Only each step's checkpointed (successful) call is counted. Tokens of
--     retried attempts stay in job_requirement_parse_attempts /
--     evidence_matching_attempts and are not included.
--   - Computed once, at completion, with the prices in force then. Changing a
--     price later does not rewrite past rows.
--
-- ai_usage_logs is deliberately NOT written: it is careerfit-assistant's chat
-- usage log (user_id + tokens, no feature or model column), so evaluation rows
-- would be indistinguishable from chat usage there.
--
-- BEFORE APPLYING, compare the live definition with the phase 3 body this file
-- copies; stop if they differ in anything but whitespace:
--   select pg_get_functiondef('public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer)'::regprocedure);
--
-- AFTER APPLYING, check the arithmetic against the 2026-12-17 live E2E run
-- (parse 1,234 in / 1,142 out; matching 3,348 in / 3,377 out; openai/gpt-5-mini):
--   select public.job_evaluation_estimated_cost_usd(1234, 1142, 'openai/gpt-5-mini', 3348, 3377, 'openai/gpt-5-mini');
--   -- expected: 0.010184

begin;

-- ---------------------------------------------------------------------------
-- 1. Price table (service-role only; no client access, no policies).
-- ---------------------------------------------------------------------------
create table if not exists public.ai_model_prices (
  model text primary key check (char_length(model) between 1 and 200),
  input_usd_per_mtok numeric(12, 6) not null check (input_usd_per_mtok >= 0),
  output_usd_per_mtok numeric(12, 6) not null check (output_usd_per_mtok >= 0),
  source text not null check (char_length(source) between 1 and 500),
  updated_at timestamptz not null default now()
);

alter table public.ai_model_prices enable row level security;
revoke all on table public.ai_model_prices from public, anon, authenticated;

-- Reviewed 2026-12-17. Re-check the source page before changing a price.
insert into public.ai_model_prices (model, input_usd_per_mtok, output_usd_per_mtok, source)
values
  ('openai/gpt-5-mini', 0.25, 2.00, 'OpenRouter model page https://openrouter.ai/openai/gpt-5-mini, reviewed 2026-12-17'),
  ('gpt-5-mini', 0.25, 2.00, 'OpenAI direct (provider_model before the OpenRouter switch), same list price, reviewed 2026-12-17')
on conflict (model) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Cost of one evaluation's checkpointed steps.
-- ---------------------------------------------------------------------------
create or replace function public.job_evaluation_estimated_cost_usd(
  p_parse_input_tokens integer,
  p_parse_output_tokens integer,
  p_parse_model text,
  p_matching_input_tokens integer,
  p_matching_output_tokens integer,
  p_matching_model text
)
returns numeric
language plpgsql
stable
set search_path = pg_catalog, public
as $$
declare
  v_price public.ai_model_prices%rowtype;
  v_cost numeric := 0;
  v_steps integer := 0;
begin
  if p_parse_input_tokens is not null or p_parse_output_tokens is not null then
    select * into v_price from public.ai_model_prices p where p.model = p_parse_model;
    if not found then
      return null;
    end if;
    v_cost := v_cost
      + coalesce(p_parse_input_tokens, 0) * v_price.input_usd_per_mtok / 1000000
      + coalesce(p_parse_output_tokens, 0) * v_price.output_usd_per_mtok / 1000000;
    v_steps := v_steps + 1;
  end if;

  if p_matching_input_tokens is not null or p_matching_output_tokens is not null then
    select * into v_price from public.ai_model_prices p where p.model = p_matching_model;
    if not found then
      return null;
    end if;
    v_cost := v_cost
      + coalesce(p_matching_input_tokens, 0) * v_price.input_usd_per_mtok / 1000000
      + coalesce(p_matching_output_tokens, 0) * v_price.output_usd_per_mtok / 1000000;
    v_steps := v_steps + 1;
  end if;

  if v_steps = 0 then
    return null;
  end if;
  return round(v_cost, 6);
end;
$$;

revoke all on function public.job_evaluation_estimated_cost_usd(integer, integer, text, integer, integer, text) from public, anon, authenticated;
grant execute on function public.job_evaluation_estimated_cost_usd(integer, integer, text, integer, integer, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. complete_job_evaluation: phase 3 body + one line (estimated_cost_usd).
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
      -- Tokens were written by the checkpoints; a failed run's spend is costed too.
      estimated_cost_usd = public.job_evaluation_estimated_cost_usd(parse_input_tokens, parse_output_tokens, parse_provider_model, matching_input_tokens, matching_output_tokens, matching_provider_model),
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

revoke all on function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer) from public, anon, authenticated;
grant execute on function public.complete_job_evaluation(uuid, uuid, text, text, text, text[], text, text, text, text, integer, integer, jsonb, integer) to service_role;

commit;

-- Optional, after review: backfill finished runs that predate this file.
-- update public.job_evaluations
-- set estimated_cost_usd = public.job_evaluation_estimated_cost_usd(parse_input_tokens, parse_output_tokens, parse_provider_model, matching_input_tokens, matching_output_tokens, matching_provider_model)
-- where status in ('succeeded', 'failed') and estimated_cost_usd is null;
