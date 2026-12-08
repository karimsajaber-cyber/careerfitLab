-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. Required by the
-- parse-job-requirements Edge Function (supabase/functions/_shared/jobRequirementSupabase.ts).
--
-- Scope: configuration, per-user quota, and privacy-safe telemetry only.
-- Parsed requirements and job description text are NOT stored in Phase 1.
--
-- Rollback (safe at any time; no user content is stored here):
--   drop function public.complete_job_requirement_parse(uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text);
--   drop function public.reserve_job_requirement_parse(uuid);
--   drop table public.job_requirement_parse_attempts;
--   drop table public.job_requirement_parser_configuration;

begin;

create table if not exists public.job_requirement_parser_configuration (
  singleton boolean primary key default true check (singleton),
  -- Ships OFF. Turning it on is an explicit decision.
  mode text not null default 'off' check (mode in ('off', 'on')),
  timeout_ms integer not null default 45000 check (timeout_ms between 1000 and 120000),
  support_operation_timeout_ms integer not null default 1500 check (support_operation_timeout_ms between 100 and 5000),
  provider_id text not null default 'openai_responses',
  provider_model text not null default 'gpt-5-mini',
  per_user_daily_limit integer not null default 10 check (per_user_daily_limit between 0 and 1000),
  global_daily_limit integer check (global_daily_limit is null or global_daily_limit >= 0),
  updated_at timestamptz not null default now()
);

insert into public.job_requirement_parser_configuration (singleton)
values (true)
on conflict (singleton) do nothing;

create table if not exists public.job_requirement_parse_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'reserved' check (status in ('reserved', 'succeeded', 'failed')),
  outcome text check (outcome is null or outcome ~ '^[a-z_]{1,64}$'),
  validation_error_codes text[] not null default '{}'
    check (cardinality(validation_error_codes) <= 20),
  requirement_count integer check (requirement_count is null or requirement_count >= 0),
  job_description_chars integer check (job_description_chars is null or job_description_chars >= 0),
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  total_tokens integer check (total_tokens is null or total_tokens >= 0),
  provider_id text,
  provider_model text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists job_requirement_parse_attempts_user_created_idx
  on public.job_requirement_parse_attempts (user_id, created_at desc);
create index if not exists job_requirement_parse_attempts_created_idx
  on public.job_requirement_parse_attempts (created_at desc);

-- No public policies: only the service role, through the functions below.
alter table public.job_requirement_parser_configuration enable row level security;
alter table public.job_requirement_parse_attempts enable row level security;
revoke all on table public.job_requirement_parser_configuration from public, anon, authenticated;
revoke all on table public.job_requirement_parse_attempts from public, anon, authenticated;
grant select on table public.job_requirement_parser_configuration to service_role;
grant select on table public.job_requirement_parse_attempts to service_role;

-- Reserves one attempt, or returns null when a limit is reached. Reserved and
-- succeeded attempts in the last 24 hours count; failed (released) ones do not,
-- so the user is never charged for work the platform failed to complete.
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

  if (
    select count(*)
    from public.job_requirement_parse_attempts a
    where a.user_id = p_user_id
      and a.status in ('reserved', 'succeeded')
      and a.created_at > now() - interval '24 hours'
  ) >= v_config.per_user_daily_limit then
    return null;
  end if;

  if v_config.global_daily_limit is not null and (
    select count(*)
    from public.job_requirement_parse_attempts a
    where a.status in ('reserved', 'succeeded')
      and a.created_at > now() - interval '24 hours'
  ) >= v_config.global_daily_limit then
    return null;
  end if;

  insert into public.job_requirement_parse_attempts (user_id)
  values (p_user_id)
  returning id into v_attempt_id;

  return v_attempt_id;
end;
$$;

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
  p_provider_model text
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
      completed_at = now()
  where id = p_attempt_id
    and status = 'reserved';

  return found;
end;
$$;

revoke all on function public.reserve_job_requirement_parse(uuid) from public, anon, authenticated;
revoke all on function public.complete_job_requirement_parse(
  uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text
) from public, anon, authenticated;
grant execute on function public.reserve_job_requirement_parse(uuid) to service_role;
grant execute on function public.complete_job_requirement_parse(
  uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text
) to service_role;

commit;
