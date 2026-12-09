-- One account per device (best effort). The browser keeps a random device id
-- in localStorage, a cookie and IndexedDB, and sends its SHA-256 hash with
-- sign-up. The signup trigger refuses a second account for the same hash.
-- Clearing all site data, a private window or another browser gets around
-- it; this stops casual duplicate accounts, not a determined person.

create table if not exists public.device_accounts (
  device_hash text primary key check (device_hash ~ '^[0-9a-f]{64}$'),
  user_id     uuid not null unique references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
alter table public.device_accounts enable row level security;
create policy "devices: admin reads" on public.device_accounts for select using (public.is_admin());
create policy "devices: admin deletes" on public.device_accounts for delete using (public.is_admin());

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_dob date; v_device text;
begin
  begin
    v_dob := (new.raw_user_meta_data ->> 'date_of_birth')::date;
  exception when others then
    raise exception 'A valid date of birth is required';
  end;
  if v_dob is null then raise exception 'Date of birth is required'; end if;

  v_device := lower(coalesce(new.raw_user_meta_data ->> 'device_id', ''));
  if v_device !~ '^[0-9a-f]{64}$' then
    raise exception 'Device check failed';
  end if;
  if exists (select 1 from public.device_accounts where device_hash = v_device) then
    raise exception 'An account already exists on this device';
  end if;

  insert into public.profiles (id, email, display_name, date_of_birth)
  values (new.id, new.email,
          coalesce(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), 'Member'),
          v_dob);
  insert into public.device_accounts (device_hash, user_id) values (v_device, new.id);
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Lets the sign-up form explain a refusal (auth hides trigger messages).
-- Hashes are random 256-bit values, so this cannot be used to enumerate.
create or replace function public.device_has_account(p_device_hash text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.device_accounts where device_hash = lower(p_device_hash));
$$;
revoke execute on function public.device_has_account(text) from public;
grant execute on function public.device_has_account(text) to anon, authenticated;
