-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review. Required by the generate-application-materials Edge
-- Function (supabase/functions/_shared/applicationMaterialsSupabase.ts).
--
-- Depends on (apply and review those first):
--   supabase/job_evaluation_phase_3_review.sql  (job_evaluations)
--
-- Scope: configuration (mode switch + limits), an atomic daily quota, and one
-- row per generation run, keyed by (user, evaluation, language, client
-- idempotency key), holding the generated materials, the deterministic audit
-- report, and token usage for future metering.
--
-- Modes (job_application_materials_configuration.mode):
-- - off      — no generation, no provider call, no charge. Ships OFF.
-- - shadow   — generated and audited; delivered and stored with its audit
--              report even when the audit found violations (calibration).
-- - enforced — any audit violation rejects the output: it is neither delivered
--              nor stored (only the audit report is kept, on a failed run).
--
-- Daily limits — single source of truth:
-- - per_user_daily_limit and global_daily_limit are the ONLY limits on
--   generation runs, enforced only by begin_application_materials, atomically,
--   per UTC calendar day, on counter rows in job_application_materials_daily_usage
--   (conditional upsert: concurrent requests cannot race past either cap).
-- - One run = one charge. A run returned as already completed, or resumed after
--   its lease expired, is never charged again. A failed run is given its charge
--   back only when no paid provider call was made (p_provider_called = false).
--
-- Stored: the generated CV bullets, cover letter, interview preparation (the
-- user's own data, built from their own evaluation), the audit report, usage.
-- NOT stored: provider prompts, raw provider output, rejected (ENFORCED) text,
-- the career profile, or the job posting.
--
-- Access model:
-- - A user can SELECT only their own rows (RLS: auth.uid() = user_id), and only
--   the user-facing columns (column grant). Idempotency keys, request hashes,
--   lease tokens, quota state, validation codes, token usage, cost, models, and
--   latency stay service-role only. The configuration and usage tables are
--   service-role only.
-- - No INSERT / UPDATE / DELETE for anon or authenticated. Rows are written only
--   by the Edge Function (service role) through the RPCs below; a client write
--   policy would let a user store "materials" the audit never checked.
-- - begin_application_materials re-checks, inside PostgreSQL, that the
--   evaluation exists, belongs to p_user_id, and succeeded.
-- - Every completion requires the lease token issued by begin_application_materials.
--
-- Rollback (deletes stored materials and today's usage counters):
--   drop function public.complete_application_materials(uuid, uuid, text, text, text, boolean, text[], text, jsonb, text, jsonb, jsonb, boolean, jsonb, integer, integer, integer, text, integer);
--   drop function public.begin_application_materials(uuid, uuid, text, text, text);
--   drop table public.job_application_materials;
--   drop table public.job_application_materials_daily_usage;
--   drop table public.job_application_materials_configuration;

begin;

create table if not exists public.job_application_materials_configuration (
  singleton boolean primary key default true check (singleton),
  -- Ships OFF. Turning it on (shadow, then enforced) is an explicit decision.
  mode text not null default 'off' check (mode in ('off', 'shadow', 'enforced')),
  provider_id text not null default 'openai_responses' check (provider_id in ('openai_responses')),
  provider_model text not null default 'gpt-5-mini' check (provider_model ~ '^[A-Za-z0-9._:-]{1,64}$'),
  provider_timeout_ms integer not null default 60000 check (provider_timeout_ms between 5000 and 120000),
  support_operation_timeout_ms integer not null default 1500 check (support_operation_timeout_ms between 100 and 5000),
  -- Longer than one full run (provider time limit + overhead).
  lease_seconds integer not null default 180 check (lease_seconds between 30 and 900),
  -- The daily limits (UTC day). The only limits on generation runs.
  per_user_daily_limit integer not null default 10 check (per_user_daily_limit between 0 and 1000),
  global_daily_limit integer check (global_daily_limit is null or global_daily_limit >= 0),
  updated_at timestamptz not null default now()
);

insert into public.job_application_materials_configuration (singleton)
values (true)
on conflict (singleton) do nothing;

-- Atomic daily counters: one 'global' row and one 'user:<uuid>' row per UTC day.
create table if not exists public.job_application_materials_daily_usage (
  usage_day date not null,
  scope_key text not null check (scope_key = 'global' or scope_key ~ '^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  run_count integer not null default 0 check (run_count >= 0),
  primary key (usage_day, scope_key)
);

create table if not exists public.job_application_materials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Must be the user's own evaluation: checked by begin_application_materials.
  evaluation_id uuid not null references public.job_evaluations(id) on delete cascade,
  -- Client-chosen; (user, evaluation, language, key) is one run.
  idempotency_key text not null check (idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'),
  -- SHA-256 of the canonical request options: the same key with other options is refused.
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  language text not null check (language in ('ar', 'en')),
  -- reserved = in progress, or interrupted (lease expired) and resumable (still charged).
  status text not null default 'reserved' check (status in ('reserved', 'succeeded', 'failed')),
  outcome text check (outcome is null or outcome ~ '^[a-z_]{1,64}$'),
  -- The mode the run completed under.
  mode text check (mode is null or mode in ('shadow', 'enforced')),
  validation_error_codes text[] not null default '{}'
    check (cardinality(validation_error_codes) <= 20),
  contract_version text,

  -- The materials (succeeded runs only). application-materials.v1.
  tailored_cv_bullets jsonb check (tailored_cv_bullets is null or jsonb_typeof(tailored_cv_bullets) = 'array'),
  cover_letter text check (cover_letter is null or char_length(cover_letter) between 1 and 12000),
  -- The cover letter's sections with their requirement / evidence citations.
  cover_letter_sections jsonb check (cover_letter_sections is null or jsonb_typeof(cover_letter_sections) = 'object'),
  interview_prep jsonb check (interview_prep is null or jsonb_typeof(interview_prep) = 'array'),
  -- The deterministic audit (application-materials-audit.v1).
  audit_passed boolean,
  audit_report jsonb check (audit_report is null or jsonb_typeof(audit_report) = 'object'),

  -- Usage metadata for future metering.
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  total_tokens integer check (total_tokens is null or total_tokens >= 0),
  provider_model text,
  -- Filled by a future metering job from a reviewed price table; never by the client.
  estimated_cost_usd numeric(12, 6) check (estimated_cost_usd is null or estimated_cost_usd >= 0),
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  provider_called boolean not null default false,

  -- Quota and lease state (service-role only).
  quota_day date,
  quota_charged boolean not null default false,
  lease_token uuid,
  lease_expires_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,

  constraint job_application_materials_idempotency unique (user_id, evaluation_id, language, idempotency_key),
  constraint job_application_materials_content_iff_succeeded check (
    (status = 'succeeded') = (
      tailored_cv_bullets is not null and cover_letter is not null and cover_letter_sections is not null
      and interview_prep is not null and audit_passed is not null and audit_report is not null
    )
  ),
  constraint job_application_materials_completed_has_mode check (status = 'reserved' or mode is not null),
  constraint job_application_materials_enforced_passed check (status <> 'succeeded' or mode <> 'enforced' or audit_passed),
  constraint job_application_materials_charge_has_day check (not quota_charged or quota_day is not null),
  constraint job_application_materials_lease_only_while_reserved check (status = 'reserved' or lease_token is null)
);

create index if not exists job_application_materials_user_created_idx
  on public.job_application_materials (user_id, created_at desc);
create index if not exists job_application_materials_created_idx
  on public.job_application_materials (created_at desc);
create index if not exists job_application_materials_evaluation_idx
  on public.job_application_materials (evaluation_id);

alter table public.job_application_materials_configuration enable row level security;
alter table public.job_application_materials_daily_usage enable row level security;
alter table public.job_application_materials enable row level security;
revoke all on table public.job_application_materials_configuration from public, anon, authenticated;
revoke all on table public.job_application_materials_daily_usage from public, anon, authenticated;
revoke all on table public.job_application_materials from public, anon, authenticated;
grant select on table public.job_application_materials_configuration to service_role;
grant select on table public.job_application_materials_daily_usage to service_role;
grant select on table public.job_application_materials to service_role;

-- Users read their own materials: user-facing columns only.
grant select (
  id, user_id, evaluation_id, language, status, outcome, mode, contract_version,
  tailored_cv_bullets, cover_letter, cover_letter_sections, interview_prep,
  audit_passed, audit_report, created_at, completed_at
) on table public.job_application_materials to authenticated;

drop policy if exists job_application_materials_select_own on public.job_application_materials;
create policy job_application_materials_select_own
  on public.job_application_materials
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- begin_application_materials: the single entry point for a run. Atomically returns
--   evaluation_not_found — no succeeded evaluation with this id belongs to p_user_id;
--   idempotency_conflict — this key was used with other options;
--   completed   — the stored materials (no charge, no lease);
--   in_progress — another request holds the lease;
--   resumed     — an interrupted run, new lease, NO new charge;
--   started     — a new run (or a failed one starting over), charged once;
--   quota_exceeded / disabled.
-- ---------------------------------------------------------------------------
create or replace function public.begin_application_materials(
  p_user_id uuid,
  p_evaluation_id uuid,
  p_language text,
  p_idempotency_key text,
  p_request_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_config public.job_application_materials_configuration%rowtype;
  v_row public.job_application_materials%rowtype;
  v_exists boolean;
  v_day date := (now() at time zone 'utc')::date;
  v_token uuid := gen_random_uuid();
  v_lease_until timestamptz;
  v_user_count integer;
  v_global_count integer;
  v_materials_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null or p_evaluation_id is null
    or p_language is null or p_language not in ('ar', 'en')
    or p_idempotency_key is null or p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$'
    or p_request_sha256 is null or p_request_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'User, evaluation, language, idempotency key and request hash are required' using errcode = '22023';
  end if;

  select * into v_config
  from public.job_application_materials_configuration
  where singleton;
  if not found or v_config.mode not in ('shadow', 'enforced') then
    return jsonb_build_object('state', 'disabled');
  end if;
  v_lease_until := now() + make_interval(secs => v_config.lease_seconds);

  -- Ownership, inside the database: never another user's (or an unfinished) evaluation.
  if not exists (
    select 1 from public.job_evaluations e
    where e.id = p_evaluation_id
      and e.user_id = p_user_id
      and e.status = 'succeeded'
  ) then
    return jsonb_build_object('state', 'evaluation_not_found');
  end if;

  -- One creator and one lease holder per (user, evaluation, language, key).
  perform pg_advisory_xact_lock(hashtextextended(
    'job_application_materials:' || p_user_id::text || ':' || p_evaluation_id::text || ':' || p_language || ':' || p_idempotency_key, 0));

  select * into v_row
  from public.job_application_materials m
  where m.user_id = p_user_id
    and m.evaluation_id = p_evaluation_id
    and m.language = p_language
    and m.idempotency_key = p_idempotency_key
  for update;
  v_exists := found;

  if v_exists and v_row.request_sha256 <> p_request_sha256 then
    return jsonb_build_object('state', 'idempotency_conflict');
  end if;

  if v_exists and v_row.status = 'succeeded' then
    return jsonb_build_object(
      'state', 'completed',
      'materials_id', v_row.id,
      'tailored_cv_bullets', v_row.tailored_cv_bullets,
      'cover_letter', v_row.cover_letter,
      'cover_letter_sections', v_row.cover_letter_sections,
      'interview_prep', v_row.interview_prep
    );
  end if;

  if v_exists and v_row.status = 'reserved' then
    if v_row.lease_expires_at is not null and v_row.lease_expires_at > now() then
      return jsonb_build_object('state', 'in_progress');
    end if;
    update public.job_application_materials
    set lease_token = v_token,
        lease_expires_at = v_lease_until,
        updated_at = now()
    where id = v_row.id;
    return jsonb_build_object('state', 'resumed', 'materials_id', v_row.id, 'lease_token', v_token);
  end if;

  -- A new run, or a failed run starting over: charge exactly once.
  if v_config.per_user_daily_limit <= 0 or coalesce(v_config.global_daily_limit, 1) <= 0 then
    return jsonb_build_object('state', 'quota_exceeded');
  end if;

  -- Conditional upserts: the row lock taken by ON CONFLICT DO UPDATE makes the
  -- check and the increment one atomic step, so concurrent requests serialize
  -- on the counter row and none can pass a cap. No row returned = cap reached.
  insert into public.job_application_materials_daily_usage as u (usage_day, scope_key, run_count)
  values (v_day, 'user:' || p_user_id::text, 1)
  on conflict (usage_day, scope_key) do update
    set run_count = u.run_count + 1
    where u.run_count < v_config.per_user_daily_limit
  returning u.run_count into v_user_count;
  if v_user_count is null then
    return jsonb_build_object('state', 'quota_exceeded');
  end if;

  insert into public.job_application_materials_daily_usage as u (usage_day, scope_key, run_count)
  values (v_day, 'global', 1)
  on conflict (usage_day, scope_key) do update
    set run_count = u.run_count + 1
    where v_config.global_daily_limit is null or u.run_count < v_config.global_daily_limit
  returning u.run_count into v_global_count;
  if v_global_count is null then
    -- Give back the user increment. This transaction still holds that row's
    -- lock, so no other request ever saw the intermediate value.
    update public.job_application_materials_daily_usage
    set run_count = run_count - 1
    where usage_day = v_day
      and scope_key = 'user:' || p_user_id::text;
    return jsonb_build_object('state', 'quota_exceeded');
  end if;

  if v_exists then
    -- Failed run starting over.
    update public.job_application_materials
    set status = 'reserved',
        outcome = null,
        mode = null,
        validation_error_codes = '{}',
        audit_passed = null,
        audit_report = null,
        provider_called = false,
        quota_day = v_day,
        quota_charged = true,
        lease_token = v_token,
        lease_expires_at = v_lease_until,
        updated_at = now(),
        completed_at = null
    where id = v_row.id;
    return jsonb_build_object('state', 'started', 'materials_id', v_row.id, 'lease_token', v_token);
  end if;

  insert into public.job_application_materials (
    user_id, evaluation_id, idempotency_key, request_sha256, language,
    quota_day, quota_charged, lease_token, lease_expires_at
  )
  values (
    p_user_id, p_evaluation_id, p_idempotency_key, p_request_sha256, p_language,
    v_day, true, v_token, v_lease_until
  )
  returning id into v_materials_id;

  return jsonb_build_object('state', 'started', 'materials_id', v_materials_id, 'lease_token', v_token);
end;
$$;

-- ---------------------------------------------------------------------------
-- complete_application_materials: ends the caller's hold on a run.
--   succeeded — stores the materials and their audit (ENFORCED: audit must pass);
--   failed    — terminal: no materials; the charge is given back only when no
--               paid provider call was made.
-- Returns false when the caller does not hold the run.
-- ---------------------------------------------------------------------------
create or replace function public.complete_application_materials(
  p_materials_id uuid,
  p_lease_token uuid,
  p_status text,
  p_outcome text,
  p_mode text,
  p_provider_called boolean,
  p_validation_error_codes text[],
  p_contract_version text,
  p_tailored_cv_bullets jsonb,
  p_cover_letter text,
  p_cover_letter_sections jsonb,
  p_interview_prep jsonb,
  p_audit_passed boolean,
  p_audit_report jsonb,
  p_input_tokens integer,
  p_output_tokens integer,
  p_total_tokens integer,
  p_provider_model text,
  p_latency_ms integer
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.job_application_materials%rowtype;
  v_succeeded boolean;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_status is null or p_status not in ('succeeded', 'failed') then
    raise exception 'Unknown completion status' using errcode = '22023';
  end if;
  if p_mode is null or p_mode not in ('shadow', 'enforced') then
    raise exception 'Unknown mode' using errcode = '22023';
  end if;
  v_succeeded := p_status = 'succeeded';
  if v_succeeded and (
    p_tailored_cv_bullets is null or jsonb_typeof(p_tailored_cv_bullets) <> 'array'
    or p_cover_letter is null
    or p_cover_letter_sections is null or jsonb_typeof(p_cover_letter_sections) <> 'object'
    or p_interview_prep is null or jsonb_typeof(p_interview_prep) <> 'array'
    or p_audit_passed is null or p_audit_report is null
  ) then
    raise exception 'A succeeded run needs its materials and audit' using errcode = '22023';
  end if;
  if v_succeeded and p_mode = 'enforced' and not p_audit_passed then
    raise exception 'ENFORCED mode never stores materials that failed the audit' using errcode = '22023';
  end if;

  select * into v_row
  from public.job_application_materials m
  where m.id = p_materials_id
    and m.status = 'reserved'
    and m.lease_token = p_lease_token
  for update;
  if not found then
    return false;
  end if;

  -- Terminal failure without a paid provider call: give the charge back.
  if not v_succeeded and not coalesce(p_provider_called, true) and v_row.quota_charged then
    update public.job_application_materials_daily_usage
    set run_count = greatest(run_count - 1, 0)
    where usage_day = v_row.quota_day
      and scope_key in ('global', 'user:' || v_row.user_id::text);
  end if;

  update public.job_application_materials
  set status = p_status,
      outcome = p_outcome,
      mode = p_mode,
      provider_called = coalesce(p_provider_called, true),
      validation_error_codes = coalesce(p_validation_error_codes, '{}'),
      contract_version = p_contract_version,
      -- Rejected / failed output is never stored.
      tailored_cv_bullets = case when v_succeeded then p_tailored_cv_bullets else null end,
      cover_letter = case when v_succeeded then p_cover_letter else null end,
      cover_letter_sections = case when v_succeeded then p_cover_letter_sections else null end,
      interview_prep = case when v_succeeded then p_interview_prep else null end,
      audit_passed = p_audit_passed,
      audit_report = p_audit_report,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      total_tokens = p_total_tokens,
      provider_model = p_provider_model,
      quota_charged = case when not v_succeeded and not coalesce(p_provider_called, true) then false else quota_charged end,
      lease_token = null,
      lease_expires_at = null,
      latency_ms = p_latency_ms,
      updated_at = now(),
      completed_at = now()
  where id = p_materials_id;

  return true;
end;
$$;

revoke all on function public.begin_application_materials(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.complete_application_materials(uuid, uuid, text, text, text, boolean, text[], text, jsonb, text, jsonb, jsonb, boolean, jsonb, integer, integer, integer, text, integer) from public, anon, authenticated;
grant execute on function public.begin_application_materials(uuid, uuid, text, text, text) to service_role;
grant execute on function public.complete_application_materials(uuid, uuid, text, text, text, boolean, text[], text, jsonb, text, jsonb, jsonb, boolean, jsonb, integer, integer, integer, text, integer) to service_role;

commit;
