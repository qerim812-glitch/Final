-- Gender (male / female), required for new sign-ups. Existing accounts keep
-- NULL until set. Like date of birth, members cannot change it themselves.
alter table public.profiles add column if not exists gender text
  check (gender in ('male', 'female'));

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_dob date; v_device text; v_gender text;
begin
  begin
    v_dob := (new.raw_user_meta_data ->> 'date_of_birth')::date;
  exception when others then
    raise exception 'A valid date of birth is required';
  end;
  if v_dob is null then raise exception 'Date of birth is required'; end if;

  v_gender := lower(coalesce(new.raw_user_meta_data ->> 'gender', ''));
  if v_gender not in ('male', 'female') then raise exception 'Gender is required'; end if;

  v_device := lower(coalesce(new.raw_user_meta_data ->> 'device_id', ''));
  if v_device !~ '^[0-9a-f]{64}$' then raise exception 'Device check failed'; end if;
  if exists (select 1 from public.device_accounts where device_hash = v_device) then
    raise exception 'An account already exists on this device';
  end if;

  insert into public.profiles (id, email, display_name, date_of_birth, gender)
  values (new.id, new.email,
          coalesce(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), 'Member'),
          v_dob, v_gender);
  insert into public.device_accounts (device_hash, user_id) values (v_device, new.id);
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create or replace function public.enforce_profile_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.date_of_birth > current_date then
    raise exception 'Date of birth cannot be in the future' using errcode = 'check_violation';
  end if;
  if public.age_years(new.date_of_birth) < 18 then
    raise exception 'You must be at least 18 years old' using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and public.is_api_caller() and not public.is_admin() then
    if new.id is distinct from old.id or new.email is distinct from old.email
       or new.is_suspended is distinct from old.is_suspended
       or new.date_of_birth is distinct from old.date_of_birth
       or new.gender is distinct from old.gender
       or new.created_at is distinct from old.created_at then
      raise exception 'Only your display name can be changed here'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
