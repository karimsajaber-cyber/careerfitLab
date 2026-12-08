-- REVIEW ONLY: execute manually in the Supabase SQL Editor after reviewing the
-- preflight failures below. This migration is intentionally independent from
-- applicant/application foreign keys so administrative data deletion never
-- restores submission eligibility.
--
-- Rollback strategy:
--   Before any live registry row is relied on, restore the prior
--   get_my_application_status() definition, drop the disposable-test reset
--   function, drop applications_one_per_applicant_idx, then drop this table.
--   After a real submission is recorded here, dropping the table would destroy
--   the one-submission history and is not a safe production rollback. Disable
--   the caller instead and retain the historical rows until a separately
--   approved data-retention decision is made.

begin;

create extension if not exists pgcrypto with schema extensions;

-- Fail before changing any state if the current application data cannot be
-- represented as one durable submission identity per verified/email identity.
do $$
begin
  if exists (
    select 1
    from public.applications ap
    group by ap.applicant_id
    having count(*) > 1
  ) then
    raise exception 'Cannot add one-application invariant: duplicate applications per applicant exist';
  end if;

  if exists (
    select 1
    from public.applications ap
    join public.applicants a on a.id = ap.applicant_id
    group by lower(btrim(a.email))
    having count(*) > 1
  ) then
    raise exception 'Cannot backfill submission registry: duplicate application emails exist';
  end if;

  if exists (
    select 1
    from public.applications ap
    join public.applicants a on a.id = ap.applicant_id
    where a.auth_user_id is not null
    group by a.auth_user_id
    having count(*) > 1
  ) then
    raise exception 'Cannot backfill submission registry: duplicate authenticated identities exist';
  end if;

  if exists (
    select 1
    from public.applications ap
    join public.applicants a on a.id = ap.applicant_id
    where nullif(btrim(a.email), '') is null
  ) then
    raise exception 'Cannot backfill submission registry: an application has no usable applicant email';
  end if;
end;
$$;

create table if not exists public.application_submission_registry (
  id uuid primary key default gen_random_uuid(),
  email_hash text not null unique
    check (email_hash ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid unique,
  -- Deliberately no foreign key: admin deletion of the original application
  -- must not delete or null out durable submission history.
  first_application_id uuid not null unique,
  first_submitted_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.application_submission_registry enable row level security;
revoke all on table public.application_submission_registry from public, anon, authenticated;
grant select on table public.application_submission_registry to service_role;

-- This is the database concurrency boundary. The handler's preflight is for a
-- clear response; this index ensures concurrent first submits cannot both win.
create unique index if not exists applications_one_per_applicant_idx
  on public.applications (applicant_id);

-- Reject an existing partial/mismatched registry rather than silently choosing
-- which identity or application should become canonical.
do $$
begin
  if exists (
    select 1
    from public.application_submission_registry r
    join public.applications ap on ap.id = r.first_application_id
    join public.applicants a on a.id = ap.applicant_id
    where r.email_hash <> encode(extensions.digest(lower(btrim(a.email)), 'sha256'), 'hex')
       or r.auth_user_id is distinct from a.auth_user_id
  ) then
    raise exception 'Cannot backfill submission registry: existing registry rows conflict with application identity data';
  end if;

  if exists (
    select 1
    from public.applications ap
    join public.applicants a on a.id = ap.applicant_id
    left join public.application_submission_registry r
      on r.email_hash = encode(extensions.digest(lower(btrim(a.email)), 'sha256'), 'hex')
    where r.id is not null
      and r.first_application_id <> ap.id
  ) then
    raise exception 'Cannot backfill submission registry: a registry email is already tied to a different application';
  end if;

  if exists (
    select 1
    from public.applications ap
    join public.applicants a on a.id = ap.applicant_id
    join public.application_submission_registry r
      on r.auth_user_id = a.auth_user_id
    where a.auth_user_id is not null
      and r.first_application_id <> ap.id
  ) then
    raise exception 'Cannot backfill submission registry: an authenticated identity is already tied to a different application';
  end if;
end;
$$;

insert into public.application_submission_registry (
  email_hash,
  auth_user_id,
  first_application_id,
  first_submitted_at
)
select
  encode(extensions.digest(lower(btrim(a.email)), 'sha256'), 'hex'),
  a.auth_user_id,
  ap.id,
  ap.submitted_at
from public.applications ap
join public.applicants a on a.id = ap.applicant_id
on conflict (email_hash) do nothing;

-- This function is the only path that creates a final application and its
-- durable submission identity. PostgreSQL executes the body as one transaction:
-- a registry uniqueness failure aborts the application insert as well.
create or replace function public.create_application_with_submission_registry(
  p_applicant_id uuid,
  p_auth_user_id uuid,
  p_motivation text,
  p_strongest_skills text,
  p_career_challenge text,
  p_portfolio_url text,
  p_additional_notes text,
  p_privacy_consent_version text
)
returns table (
  application_id uuid,
  registry_id uuid,
  submitted_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_application public.applications%rowtype;
  v_registry_id uuid;
  v_email text;
  v_email_hash text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if p_applicant_id is null
     or p_auth_user_id is null then
    raise exception 'Invalid application submission identity';
  end if;

  -- Derive the registry identity only from the verified Auth-linked applicant.
  select lower(btrim(a.email))
  into v_email
  from public.applicants a
  where a.id = p_applicant_id
    and a.auth_user_id = p_auth_user_id
  for key share;
  if not found
     or v_email is null
     or v_email = ''
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Applicant identity mismatch';
  end if;
  v_email_hash := encode(extensions.digest(v_email, 'sha256'), 'hex');

  insert into public.applications (
    applicant_id,
    motivation,
    strongest_skills,
    career_challenge,
    portfolio_url,
    additional_notes,
    privacy_consent,
    privacy_consent_version
  )
  values (
    p_applicant_id,
    p_motivation,
    p_strongest_skills,
    p_career_challenge,
    p_portfolio_url,
    p_additional_notes,
    true,
    p_privacy_consent_version
  )
  returning * into v_application;

  insert into public.application_submission_registry (
    email_hash,
    auth_user_id,
    first_application_id,
    first_submitted_at
  )
  values (
    v_email_hash,
    p_auth_user_id,
    v_application.id,
    v_application.submitted_at
  )
  returning id into v_registry_id;

  return query
  select v_application.id, v_registry_id, v_application.submitted_at;
end;
$$;

-- Direct registry deletion is prohibited. This rollback deletes only the row
-- created for the exact application already confirmed deleted by the handler.
create or replace function public.rollback_application_submission_registry(
  p_application_id uuid,
  p_registry_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if exists (
    select 1
    from public.applications ap
    where ap.id = p_application_id
  ) then
    return false;
  end if;

  delete from public.application_submission_registry r
  where r.id = p_registry_id
    and r.first_application_id = p_application_id;

  return found;
end;
$$;

revoke all on function public.create_application_with_submission_registry(
  uuid, uuid, text, text, text, text, text, text
) from public, anon, authenticated;
revoke all on function public.rollback_application_submission_registry(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_application_with_submission_registry(
  uuid, uuid, text, text, text, text, text, text
) to service_role;
grant execute on function public.rollback_application_submission_registry(uuid, uuid)
  to service_role;

-- Preserve the existing verified-email and legacy/identity-conflict semantics.
-- The registry is consulted only after an existing conflicting applicant was
-- identified, so legacy rows do not become silently claimable or masked.
create or replace function public.get_my_application_status()
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth, extensions
as $$
declare
  v_user_id uuid;
  v_email text;
  v_applicant_id uuid;
  v_existing_owner uuid;
  v_email_hash text;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select lower(btrim(u.email))
  into v_email
  from auth.users u
  where u.id = v_user_id
    and u.email_confirmed_at is not null;

  if v_email is null then
    raise exception 'Verified email required';
  end if;

  select a.id
  into v_applicant_id
  from public.applicants a
  where a.auth_user_id = v_user_id
  limit 1;

  if v_applicant_id is not null then
    if exists (
      select 1
      from public.applications ap
      where ap.applicant_id = v_applicant_id
    ) then
      return 'already_submitted';
    end if;
  else
    select a.auth_user_id
    into v_existing_owner
    from public.applicants a
    where lower(btrim(a.email)) = v_email
    limit 1;

    if found then
      if v_existing_owner is null then
        return 'legacy_identity_conflict';
      end if;
      if v_existing_owner <> v_user_id then
        return 'identity_conflict';
      end if;
    end if;
  end if;

  v_email_hash := encode(digest(v_email, 'sha256'), 'hex');
  if exists (
    select 1
    from public.application_submission_registry r
    where r.email_hash = v_email_hash
       or r.auth_user_id = v_user_id
  ) then
    return 'already_submitted';
  end if;

  return 'ready';
end;
$$;

revoke all on function public.get_my_application_status() from public, anon, authenticated;
grant execute on function public.get_my_application_status() to authenticated;

-- This is the sole narrow reset for disposable fixture identities. It does not
-- touch applications, applicants, Auth users, or other production identities.
create or replace function public.reset_disposable_test_submission_identity(
  p_email text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  v_email text := lower(btrim(p_email));
begin
  if auth.role() <> 'service_role' then
    raise exception 'Unauthorized';
  end if;

  if v_email !~ '^[^@]+@(?:example\.test|test\.invalid)$' then
    raise exception 'Only disposable test identities may be reset';
  end if;

  delete from public.application_submission_registry
  where email_hash = encode(digest(v_email, 'sha256'), 'hex');

  return found;
end;
$$;

revoke all on function public.reset_disposable_test_submission_identity(text)
  from public, anon, authenticated;
grant execute on function public.reset_disposable_test_submission_identity(text)
  to service_role;

commit;
