-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review.
--
-- Depends on (must already be applied):
--   supabase/job_requirement_parser_phase_1_review.sql  (job_requirement_parse_attempts, complete_job_requirement_parse)
--   supabase/evidence_matching_review.sql               (evidence_matching_attempts, complete_evidence_matching)
--   supabase/job_evaluation_phase_3_review.sql          (job_evaluations, reserve_job_evaluation_cycle_attempt)
--   supabase/job_evaluation_cost_review.sql             (ai_model_prices, job_evaluations.estimated_cost_usd)
--
-- Apply BEFORE deploying the Edge Functions that send p_provider_cost_usd.
-- (Older deployed code keeps working: the new parameter defaults to null.)
--
-- Scope: makes AI spend traceable per evaluation, and separates estimated
-- from actual cost.
--
--   ESTIMATED cost = stored token counts x the reviewed list price in
--     ai_model_prices. job_evaluations.estimated_cost_usd (cost review file)
--     is this estimate for each step's CHECKPOINTED (successful) call only.
--   ACTUAL cost    = what the provider says it charged: OpenRouter returns
--     usage.cost (USD) per call; the Edge Functions now pass it as
--     p_provider_cost_usd and it is stored per attempt. Null when the
--     provider did not report one. Reconcile with the OpenRouter dashboard.
--
--   1. Both attempt tables get job_evaluation_id (the run that made the
--      attempt; null for the standalone endpoints) and provider_cost_usd.
--   2. reserve_job_evaluation_cycle_attempt fills job_evaluation_id, so
--      retried and failed attempts of a run can be attributed to it. Before
--      this, retry attempts carried only user_id. Same signature and grants;
--      every other line is the phase 3 definition.
--   3. complete_job_requirement_parse / complete_evidence_matching take an
--      optional p_provider_cost_usd (default null). Postgres cannot add a
--      parameter in place, so the old signature is dropped and the new one
--      created in the same transaction.
--   4. Service-role-only views (security_invoker): ai_attempt_costs (one row
--      per attempt: estimated and actual USD); job_evaluation_costs (per run:
--      the checkpointed estimate, the estimate over ALL its attempts, retries
--      and failures included, the actual cost, and how many attempts are
--      unmetered); ai_attempt_daily_costs (per UTC day and cycle, standalone
--      endpoints included). security_invoker needs Postgres 15+.
--
-- Full-rollback order changes: the attempt tables now reference
-- job_evaluations, so this file's rollback must run BEFORE the phase 3 drop.
--
-- Token tracking on failures (Edge Function side, same change set): a call
-- the provider answered and billed, whose output was then rejected
-- (truncated, not JSON, fails the contract), now records its tokens on the
-- failed attempt. In Cycle 2, if matching fails after extraction succeeded,
-- the extraction tokens are recorded. A timed-out or network-failed call has
-- no known usage: its attempt has null tokens and counts as "unmetered".
--
-- Note on the cost review's two figures: its header expects 0.010184 for
-- parse 1,234 in / 1,142 out and matching 3,348 in / 3,377 out, while the
-- commit message reports estimated_cost_usd = 0.011613. Both are correct;
-- they come from two separate runs with different token counts. Both use the
-- same price row (openai/gpt-5-mini: 0.25 in / 2.00 out per million tokens).
--
-- BEFORE APPLYING, compare each live definition with the file it copies;
-- stop if they differ in anything but whitespace:
--   select pg_get_functiondef('public.reserve_job_evaluation_cycle_attempt(uuid, uuid, text)'::regprocedure);
--   select pg_get_functiondef('public.complete_job_requirement_parse(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text)'::regprocedure);
--   select pg_get_functiondef('public.complete_evidence_matching(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, text, text)'::regprocedure);
--
-- Rollback (loses only job_evaluation_id links and provider_cost_usd values):
--   drop view public.ai_attempt_daily_costs;
--   drop view public.job_evaluation_costs;
--   drop view public.ai_attempt_costs;
--   drop function public.complete_job_requirement_parse(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text, numeric);
--   drop function public.complete_evidence_matching(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, text, text, numeric);
--   -- then re-run both complete_* definitions (and their revoke / grant) from their
--   -- original files, and reserve_job_evaluation_cycle_attempt from the phase 3 file;
--   alter table public.job_requirement_parse_attempts drop column job_evaluation_id, drop column provider_cost_usd;
--   alter table public.evidence_matching_attempts drop column job_evaluation_id, drop column provider_cost_usd;

begin;

-- ---------------------------------------------------------------------------
-- 1. Attempt columns: owning run and provider-reported cost.
-- ---------------------------------------------------------------------------
alter table public.job_requirement_parse_attempts
  add column if not exists job_evaluation_id uuid references public.job_evaluations(id) on delete set null,
  add column if not exists provider_cost_usd numeric check (provider_cost_usd is null or provider_cost_usd >= 0);
alter table public.evidence_matching_attempts
  add column if not exists job_evaluation_id uuid references public.job_evaluations(id) on delete set null,
  add column if not exists provider_cost_usd numeric check (provider_cost_usd is null or provider_cost_usd >= 0);

create index if not exists job_requirement_parse_attempts_evaluation_idx
  on public.job_requirement_parse_attempts (job_evaluation_id) where job_evaluation_id is not null;
create index if not exists evidence_matching_attempts_evaluation_idx
  on public.evidence_matching_attempts (job_evaluation_id) where job_evaluation_id is not null;

-- ---------------------------------------------------------------------------
-- 2. reserve_job_evaluation_cycle_attempt: link each attempt to its run.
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
    insert into public.job_requirement_parse_attempts (user_id, job_evaluation_id)
    values (v_row.user_id, v_row.id)
    returning id into v_attempt_id;
  else
    if v_row.evidence_matching_attempt_count >= v_max then
      return jsonb_build_object('state', 'exhausted');
    end if;
    update public.job_evaluations
    set evidence_matching_attempt_count = evidence_matching_attempt_count + 1,
        updated_at = now()
    where id = v_row.id;
    insert into public.evidence_matching_attempts (user_id, job_evaluation_id)
    values (v_row.user_id, v_row.id)
    returning id into v_attempt_id;
  end if;

  return jsonb_build_object('state', 'reserved', 'attempt_id', v_attempt_id);
end;
$$;

revoke all on function public.reserve_job_evaluation_cycle_attempt(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.reserve_job_evaluation_cycle_attempt(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Attempt completion: optional provider-reported cost.
-- ---------------------------------------------------------------------------
drop function public.complete_job_requirement_parse(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text);

-- Completes a reserved attempt exactly once. Telemetry only: no job text.
create or replace function public.complete_job_requirement_parse(
  p_attempt_id uuid,
  p_succeeded boolean,
  p_outcome text,
  p_validation_error_codes text[],
  p_requirement_count integer,
  p_job_description_chars integer,
  p_latency_ms integer,
  p_input_tokens integer,
  p_output_tokens integer,
  p_total_tokens integer,
  p_provider_id text,
  p_provider_model text,
  -- The provider-reported (actual) charge in USD; null when the provider reported none.
  p_provider_cost_usd numeric default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  update public.job_requirement_parse_attempts
  set status = case when p_succeeded then 'succeeded' else 'failed' end,
      outcome = p_outcome,
      validation_error_codes = coalesce(p_validation_error_codes, '{}'),
      requirement_count = p_requirement_count,
      job_description_chars = p_job_description_chars,
      latency_ms = p_latency_ms,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      total_tokens = p_total_tokens,
      provider_id = p_provider_id,
      provider_model = p_provider_model,
      provider_cost_usd = p_provider_cost_usd,
      completed_at = now()
  where id = p_attempt_id
    and status = 'reserved';

  return found;
end;
$$;

revoke all on function public.complete_job_requirement_parse(
  uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text, numeric
) from public, anon, authenticated;
grant execute on function public.complete_job_requirement_parse(
  uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text, numeric
) to service_role;

drop function public.complete_evidence_matching(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, text, text);

-- Completes a reserved attempt exactly once. Telemetry only: counts, no text.
create or replace function public.complete_evidence_matching(
  p_attempt_id uuid,
  p_succeeded boolean,
  p_outcome text,
  p_validation_error_codes text[],
  p_requirement_count integer,
  p_evidence_count integer,
  p_met_count integer,
  p_partially_met_count integer,
  p_missing_count integer,
  p_unknown_count integer,
  p_not_applicable_count integer,
  p_latency_ms integer,
  p_input_tokens integer,
  p_output_tokens integer,
  p_total_tokens integer,
  p_provider_id text,
  p_provider_model text,
  -- The provider-reported (actual) charge in USD; null when the provider reported none.
  p_provider_cost_usd numeric default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  update public.evidence_matching_attempts
  set status = case when p_succeeded then 'succeeded' else 'failed' end,
      outcome = p_outcome,
      validation_error_codes = coalesce(p_validation_error_codes, '{}'),
      requirement_count = p_requirement_count,
      evidence_count = p_evidence_count,
      met_count = p_met_count,
      partially_met_count = p_partially_met_count,
      missing_count = p_missing_count,
      unknown_count = p_unknown_count,
      not_applicable_count = p_not_applicable_count,
      latency_ms = p_latency_ms,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      total_tokens = p_total_tokens,
      provider_id = p_provider_id,
      provider_model = p_provider_model,
      provider_cost_usd = p_provider_cost_usd,
      completed_at = now()
  where id = p_attempt_id
    and status = 'reserved';

  return found;
end;
$$;

revoke all on function public.complete_evidence_matching(
  uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, text, text, numeric
) from public, anon, authenticated;
grant execute on function public.complete_evidence_matching(
  uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, text, text, numeric
) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Reporting views (service-role only; security_invoker, so table RLS applies).
-- ---------------------------------------------------------------------------
-- One row per AI attempt with its estimate. estimated_usd is null when the
-- attempt has tokens but its model has no price row (never guessed as 0), and
-- 0 when it has no tokens (unanswered call: see is_metered).
create or replace view public.ai_attempt_costs
with (security_invoker = true)
as
with attempts as (
  select 'requirements'::text as cycle, a.id as attempt_id, a.job_evaluation_id, a.user_id, a.status, a.outcome,
         a.input_tokens, a.output_tokens, a.total_tokens, a.provider_model, a.provider_cost_usd, a.created_at
  from public.job_requirement_parse_attempts a
  union all
  select 'evidence'::text, a.id, a.job_evaluation_id, a.user_id, a.status, a.outcome,
         a.input_tokens, a.output_tokens, a.total_tokens, a.provider_model, a.provider_cost_usd, a.created_at
  from public.evidence_matching_attempts a
)
select t.cycle, t.attempt_id, t.job_evaluation_id, t.user_id, t.status, t.outcome, t.provider_model, t.created_at,
       t.input_tokens, t.output_tokens, t.total_tokens,
       (t.input_tokens is not null or t.output_tokens is not null) as is_metered,
       case
         when t.input_tokens is null and t.output_tokens is null then 0
         when p.model is null then null
         else coalesce(t.input_tokens, 0) * p.input_usd_per_mtok / 1000000
            + coalesce(t.output_tokens, 0) * p.output_usd_per_mtok / 1000000
       end as estimated_usd,
       t.provider_cost_usd as actual_usd
from attempts t
left join public.ai_model_prices p on p.model = t.provider_model;

-- Per evaluation run. Compare:
--   estimated_checkpointed_cost_usd  successful steps only (job_evaluations.estimated_cost_usd);
--   estimated_all_attempts_cost_usd  every attempt the run made, retries and failures included
--                                    (null if any metered attempt has no price);
--   actual_cost_usd                  sum of provider-reported charges; complete only when
--                                    actual_cost_attempt_count = metered_attempt_count;
--   unmetered_attempt_count          attempts with no known usage (timeouts, network / HTTP errors).
-- Runs made before this file have no linked retry attempts: only the checkpointed estimate.
create or replace view public.job_evaluation_costs
with (security_invoker = true)
as
select e.id as evaluation_id,
       e.user_id,
       e.status,
       e.outcome,
       e.created_at,
       e.requirement_parse_attempt_count,
       e.evidence_matching_attempt_count,
       e.estimated_cost_usd as estimated_checkpointed_cost_usd,
       case
         when count(c.attempt_id) = 0 then null
         when bool_or(c.is_metered and c.estimated_usd is null) then null
         else round(sum(c.estimated_usd), 6)
       end as estimated_all_attempts_cost_usd,
       sum(c.actual_usd) as actual_cost_usd,
       count(c.attempt_id) as attempt_count,
       count(c.attempt_id) filter (where c.status = 'failed') as failed_attempt_count,
       count(c.attempt_id) filter (where c.is_metered) as metered_attempt_count,
       count(c.attempt_id) filter (where c.actual_usd is not null) as actual_cost_attempt_count,
       count(c.attempt_id) filter (where c.status <> 'succeeded' and not c.is_metered and c.actual_usd is null) as unmetered_attempt_count
from public.job_evaluations e
left join public.ai_attempt_costs c on c.job_evaluation_id = e.id
group by e.id;

-- All AI spend per UTC day and cycle (evaluation runs and standalone endpoints).
create or replace view public.ai_attempt_daily_costs
with (security_invoker = true)
as
select (c.created_at at time zone 'utc')::date as usage_day,
       c.cycle,
       count(*) as attempt_count,
       count(*) filter (where c.status = 'failed') as failed_attempt_count,
       count(*) filter (where c.job_evaluation_id is null) as standalone_attempt_count,
       count(*) filter (where c.status <> 'succeeded' and not c.is_metered and c.actual_usd is null) as unmetered_attempt_count,
       sum(c.total_tokens) as total_tokens,
       case when bool_or(c.is_metered and c.estimated_usd is null) then null else round(sum(c.estimated_usd), 6) end as estimated_cost_usd,
       sum(c.actual_usd) as actual_cost_usd,
       count(*) filter (where c.actual_usd is not null) as actual_cost_attempt_count
from public.ai_attempt_costs c
group by 1, 2;

revoke all on table public.ai_attempt_costs from public, anon, authenticated;
revoke all on table public.job_evaluation_costs from public, anon, authenticated;
revoke all on table public.ai_attempt_daily_costs from public, anon, authenticated;
grant select on table public.ai_attempt_costs to service_role;
grant select on table public.job_evaluation_costs to service_role;
grant select on table public.ai_attempt_daily_costs to service_role;

commit;

-- Optional, after review: link the checkpointed attempt of runs that predate this
-- file (their retry attempts cannot be recovered).
-- update public.job_requirement_parse_attempts a set job_evaluation_id = e.id
-- from public.job_evaluations e where e.job_requirement_parse_attempt_id = a.id and a.job_evaluation_id is null;
-- update public.evidence_matching_attempts a set job_evaluation_id = e.id
-- from public.job_evaluations e where e.evidence_matching_attempt_id = a.id and a.job_evaluation_id is null;
