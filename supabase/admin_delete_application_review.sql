-- REVIEW ONLY: execute manually in the Supabase SQL Editor.
-- This function is not applied automatically.

begin;

create or replace function public.admin_delete_application(
  p_application_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_application_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not public.is_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  if p_application_id is null then
    raise exception 'Application identifier is required' using errcode = '22023';
  end if;

  select a.id
  into v_application_id
  from public.applications a
  where a.id = p_application_id
  for update;

  if not found then
    raise exception 'Application not found' using errcode = 'P0002';
  end if;

  -- Verified foreign keys delete only application-scoped cv_documents and
  -- quiz_attempts rows. Applicant, profile, and Auth records are untouched.
  delete from public.applications
  where id = v_application_id;

  return v_application_id;
end;
$$;

revoke all on function public.admin_delete_application(uuid) from public, anon;
grant execute on function public.admin_delete_application(uuid) to authenticated;

commit;
