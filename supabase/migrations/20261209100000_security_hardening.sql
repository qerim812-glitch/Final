-- Social Circle: close security holes found in the audit of the existing schema.

-- 1. Admin = app_metadata.role 'admin' AND an MFA-verified (aal2) session.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
                  and (auth.jwt() ->> 'aal') = 'aal2', false);
$$;

-- Admin flag without the MFA requirement, so the UI can prompt for 2FA.
create or replace function public.is_admin_account() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false);
$$;

-- 2. Users may only change harmless profile columns. Before this, any user
--    could un-suspend themselves or change their own date of birth.
create or replace function public.guard_profile_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_admin() then
    if new.id is distinct from old.id or new.email is distinct from old.email
       or new.is_suspended is distinct from old.is_suspended
       or new.date_of_birth is distinct from old.date_of_birth then
      raise exception 'You can only change your display name and avatar'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard_update on public.profiles;
create trigger profiles_guard_update before update on public.profiles
  for each row execute function public.guard_profile_update();

-- Profiles are created only by the signup trigger, never by hand.
drop policy if exists "profiles: insert own" on public.profiles;

-- Keep profiles.email in step with the auth email.
create or replace function public.sync_profile_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;
drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.sync_profile_email();

-- No silent default birth date (it bypassed the 18+ check).
create or replace function public.fix_missing_profile() returns text
language plpgsql security definer set search_path = '' as $$
declare v_user_id uuid := auth.uid(); v_email text; v_name text; v_dob date;
begin
  if v_user_id is null then raise exception 'You must be signed in'; end if;
  if exists (select 1 from public.profiles where id = v_user_id) then return 'ok:already_exists'; end if;
  select u.email::text, nullif(u.raw_user_meta_data ->> 'display_name', ''),
         (u.raw_user_meta_data ->> 'date_of_birth')::date
    into v_email, v_name, v_dob from auth.users u where u.id = v_user_id;
  if v_dob is null then raise exception 'Date of birth is required'; end if;
  insert into public.profiles (id, email, display_name, date_of_birth)
  values (v_user_id, v_email::citext, v_name, v_dob);
  return 'ok:created';
end $$;

-- 3. Reviews: owners edit only rating/comment (could un-hide moderated reviews).
create or replace function public.guard_review_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_admin() then
    if new.is_hidden is distinct from old.is_hidden or new.user_id is distinct from old.user_id
       or new.venue_slug is distinct from old.venue_slug then
      raise exception 'Only rating and comment can be edited' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists reviews_guard_update on public.reviews;
create trigger reviews_guard_update before update on public.reviews
  for each row execute function public.guard_review_update();

-- 4. DM recipients may only mark messages read (could rewrite text/sender).
create or replace function public.guard_dm_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_admin() then
    if new.body is distinct from old.body or new.sender_id is distinct from old.sender_id
       or new.recipient_id is distinct from old.recipient_id or new.created_at is distinct from old.created_at then
      raise exception 'Messages cannot be edited' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists dm_guard_update on public.direct_messages;
create trigger dm_guard_update before update on public.direct_messages
  for each row execute function public.guard_dm_update();
drop policy if exists "dm: admin deletes" on public.direct_messages;
create policy "dm: admin deletes" on public.direct_messages for delete using (public.is_admin());

-- 5. Connections: the addressee may only change status. Before, rewriting
--    requester_id forged an accepted connection with anyone and exposed
--    their venue check-ins.
create or replace function public.guard_connection_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.requester_id is distinct from old.requester_id or new.addressee_id is distinct from old.addressee_id
       or new.created_at is distinct from old.created_at then
      raise exception 'Only the status of a connection can change' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists connections_guard_update on public.connections;
create trigger connections_guard_update before update on public.connections
  for each row execute function public.guard_connection_update();
drop policy if exists "connections: request" on public.connections;
create policy "connections: request" on public.connections for insert with check (
  auth.uid() = requester_id and status = 'pending'
  and not public.is_blocked_between(requester_id, addressee_id)
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_suspended = false));

-- Only answer block questions that involve the caller.
create or replace function public.is_blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() in (a, b) and exists (
    select 1 from public.blocks
     where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a));
$$;

-- 6. Donations: users declare pending donations only, with no provider ref
--    (a user-chosen provider_ref could squat a real payment's reference).
drop policy if exists "donations: declare own" on public.donations;
create policy "donations: declare own" on public.donations for insert with check (
  auth.uid() = user_id and status = 'pending' and provider_ref is null);

-- 7. SECURITY DEFINER functions: nothing callable by anonymous visitors.
revoke execute on function public.blocked_user_ids(), public.fix_missing_profile(),
  public.handle_new_user(), public.mutual_connections(uuid), public.my_connections(),
  public.pending_connection_requests(), public.venue_social_feed(text, date),
  public.venue_availability(text, date),
  public.book_venue(text, date, time, integer, uuid), public.sync_profile_email()
  from public, anon;
revoke execute on function public.handle_new_user(), public.sync_profile_email() from authenticated;
revoke execute on function public.is_blocked_between(uuid, uuid) from public, anon;
grant execute on function public.is_blocked_between(uuid, uuid) to authenticated;
revoke execute on function public.is_admin_account() from public, anon;
grant execute on function public.is_admin_account() to authenticated;

-- 8. Move citext out of the API-exposed schema.
create schema if not exists extensions;
alter extension citext set schema extensions;
