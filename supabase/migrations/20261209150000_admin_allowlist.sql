-- Admin allowlist: an address listed here becomes admin when it CONFIRMS its
-- email (not at sign-up, so nobody can claim it by signing up first).
-- Admin pages still require 2FA (aal2) on top of this.
create table if not exists public.admin_allowlist (
  email extensions.citext primary key
);
alter table public.admin_allowlist enable row level security;
create policy "admin allowlist: admin reads" on public.admin_allowlist for select using (public.is_admin());

insert into public.admin_allowlist (email) values ('qerim812@gmail.com') on conflict do nothing;

create or replace function public.grant_admin_on_confirm() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null
     and exists (select 1 from public.admin_allowlist a where a.email = new.email::extensions.citext) then
    new.raw_app_meta_data := coalesce(new.raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb;
  end if;
  return new;
end $$;
revoke execute on function public.grant_admin_on_confirm() from public, anon, authenticated;
drop trigger if exists on_auth_user_confirmed_admin on auth.users;
create trigger on_auth_user_confirmed_admin before update of email_confirmed_at on auth.users
  for each row execute function public.grant_admin_on_confirm();
