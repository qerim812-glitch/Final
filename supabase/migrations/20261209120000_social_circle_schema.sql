-- The Social Circle — complete database schema (Supabase / Postgres).
--
-- Security model: the browser talks to Postgres through Supabase's API with
-- the public key, so Row Level Security on every table IS the access control.
-- Accounts are Supabase Auth users; each has one row in public.profiles.
-- Admins: auth app_metadata.role = 'admin' AND a 2FA-verified (aal2) session.

begin;

-- ── Keep the old prototype tables, out of reach of the API ──────────────────
create schema if not exists legacy_backup;
revoke all on schema legacy_backup from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['users','bookings','favorites','reviews','chat_messages',
    'direct_messages','reports','activity','venues','bar_locations','donations'] loop
    if exists (select 1 from information_schema.tables where table_schema='public' and table_name=t) then
      execute format('alter table public.%I set schema legacy_backup', t);
    end if;
  end loop;
end $$;

create extension if not exists citext with schema extensions;

-- ── Helpers ──────────────────────────────────────────────────────────────────
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
                  and (auth.jwt() ->> 'aal') = 'aal2', false);
$$;

-- Admin account, 2FA not yet completed (lets the UI ask for the code).
create or replace function public.is_admin_account() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false);
$$;

-- True for API callers (signed-in users and visitors); false inside
-- SECURITY DEFINER functions and for the auth service.
create or replace function public.is_api_caller() returns boolean
language sql stable set search_path = '' as $$
  select current_user in ('authenticated', 'anon');
$$;

-- ── Profiles ─────────────────────────────────────────────────────────────────
create table public.profiles (
  id             uuid primary key references auth.users (id) on delete cascade,
  email          extensions.citext not null,
  display_name   text not null check (char_length(btrim(display_name)) between 2 and 40),
  date_of_birth  date not null,
  is_suspended   boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create or replace function public.age_years(dob date) returns integer
language sql stable set search_path = '' as $$
  select extract(year from age(current_date, dob))::integer;
$$;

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
       or new.created_at is distinct from old.created_at then
      raise exception 'Only your display name can be changed here'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
create trigger profiles_rules before insert or update on public.profiles
  for each row execute function public.enforce_profile_rules();
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- Create the profile from sign-up metadata. Fails the sign-up when the
-- birth date is missing or the person is under 18.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_dob date;
begin
  begin
    v_dob := (new.raw_user_meta_data ->> 'date_of_birth')::date;
  exception when others then
    raise exception 'A valid date of birth is required';
  end;
  if v_dob is null then raise exception 'Date of birth is required'; end if;
  insert into public.profiles (id, email, display_name, date_of_birth)
  values (new.id, new.email,
          coalesce(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), 'Member'),
          v_dob);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.sync_profile_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.sync_profile_email();

alter table public.profiles enable row level security;
create policy "profiles: read own" on public.profiles for select using (auth.uid() = id);
create policy "profiles: admin reads all" on public.profiles for select using (public.is_admin());
create policy "profiles: update own" on public.profiles for update
  using (auth.uid() = id) with check (auth.uid() = id);
create policy "profiles: admin updates" on public.profiles for update
  using (public.is_admin()) with check (public.is_admin());

-- ── Venues ───────────────────────────────────────────────────────────────────
create table public.venues (
  slug                   text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 64),
  name                   text not null check (char_length(btrim(name)) between 1 and 128),
  description            text not null default '' check (char_length(description) <= 1024),
  image_url              text not null default '' check (image_url = '' or image_url ~ '^https?://'),
  location_url           text not null default '' check (location_url = '' or location_url ~ '^https?://'),
  min_age                integer not null default 18 check (min_age between 18 and 120),
  max_age                integer not null default 99 check (max_age between 18 and 120),
  capacity               integer not null default 100 check (capacity > 0),
  active_count           integer not null default 0 check (active_count >= 0),
  total_bookings         integer not null default 0 check (total_bookings >= 0),
  has_locations_dropdown boolean not null default false,
  age_breakdown          jsonb not null default '{}'::jsonb check (jsonb_typeof(age_breakdown) = 'object'),
  is_active              boolean not null default true,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint venues_age_range check (max_age >= min_age)
);
create trigger venues_touch before update on public.venues
  for each row execute function public.touch_updated_at();
alter table public.venues enable row level security;
create policy "venues: public reads active" on public.venues for select using (is_active or public.is_admin());
create policy "venues: admin writes" on public.venues for all using (public.is_admin()) with check (public.is_admin());

create table public.venue_locations (
  id          uuid primary key default gen_random_uuid(),
  venue_slug  text not null references public.venues (slug) on delete cascade on update cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 128),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (venue_slug, name)
);
alter table public.venue_locations enable row level security;
create policy "locations: public reads active" on public.venue_locations for select using (is_active or public.is_admin());
create policy "locations: admin writes" on public.venue_locations for all using (public.is_admin()) with check (public.is_admin());

-- ── Bookings (members create them only through book_venue) ───────────────────
create table public.bookings (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  venue_slug    text not null references public.venues (slug) on update cascade,
  location_id   uuid references public.venue_locations (id) on delete set null,
  booking_date  date not null,
  booking_time  time not null,
  party_size    integer not null default 1 check (party_size between 1 and 20),
  status        text not null default 'confirmed' check (status in ('confirmed','cancelled','completed')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index bookings_user_idx on public.bookings (user_id, created_at desc);
create index bookings_slot_idx on public.bookings (venue_slug, booking_date, booking_time) where status = 'confirmed';
create trigger bookings_touch before update on public.bookings
  for each row execute function public.touch_updated_at();

create or replace function public.enforce_booking_cancel_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not public.is_api_caller() or public.is_admin() then return new; end if;
  if old.status <> 'confirmed' or new.status <> 'cancelled'
     or (to_jsonb(new) - 'status' - 'updated_at') <> (to_jsonb(old) - 'status' - 'updated_at') then
    raise exception 'A booking can only be cancelled' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger bookings_cancel_only before update on public.bookings
  for each row execute function public.enforce_booking_cancel_only();

alter table public.bookings enable row level security;
create policy "bookings: read own" on public.bookings for select using (auth.uid() = user_id);
create policy "bookings: cancel own" on public.bookings for update
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "bookings: admin manages" on public.bookings for all using (public.is_admin()) with check (public.is_admin());

create or replace function public.book_venue(
  p_venue_slug text, p_booking_date date, p_booking_time time,
  p_party_size integer default 1, p_location_id uuid default null)
returns public.bookings
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_profile public.profiles;
  v_venue public.venues;
  v_taken integer;
  v_booking public.bookings;
begin
  if v_user is null then raise exception 'You must be signed in to book' using errcode = 'insufficient_privilege'; end if;
  select * into v_profile from public.profiles where id = v_user;
  if not found then raise exception 'Profile not found'; end if;
  if v_profile.is_suspended then raise exception 'This account is suspended' using errcode = 'insufficient_privilege'; end if;
  if p_booking_date < (now() at time zone 'Europe/Tirane')::date then raise exception 'Cannot book a date in the past'; end if;
  if p_booking_date > current_date + 365 then raise exception 'Bookings open up to a year ahead'; end if;
  if p_party_size is null or p_party_size not between 1 and 20 then raise exception 'Party size must be 1 to 20'; end if;
  select * into v_venue from public.venues where slug = p_venue_slug and is_active for update;
  if not found then raise exception 'Venue not found or not accepting bookings'; end if;
  if public.age_years(v_profile.date_of_birth) not between v_venue.min_age and v_venue.max_age then
    raise exception 'This venue admits ages % to %', v_venue.min_age, v_venue.max_age using errcode = 'check_violation';
  end if;
  if v_venue.has_locations_dropdown and p_location_id is null then
    raise exception 'Please choose a location';
  end if;
  if p_location_id is not null and not exists (
    select 1 from public.venue_locations where id = p_location_id and venue_slug = p_venue_slug and is_active) then
    raise exception 'That location does not belong to this venue';
  end if;
  if (select count(*) from public.bookings where user_id = v_user and created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many bookings today' using errcode = 'check_violation';
  end if;
  select coalesce(sum(party_size), 0) into v_taken from public.bookings
   where venue_slug = p_venue_slug and booking_date = p_booking_date
     and booking_time = p_booking_time and status = 'confirmed';
  if v_taken + p_party_size > v_venue.capacity then
    raise exception 'Only % seats left at that time', greatest(v_venue.capacity - v_taken, 0) using errcode = 'check_violation';
  end if;
  insert into public.bookings (user_id, venue_slug, location_id, booking_date, booking_time, party_size)
  values (v_user, p_venue_slug, p_location_id, p_booking_date, p_booking_time, p_party_size)
  returning * into v_booking;
  return v_booking;
end $$;

-- ── Favorites ────────────────────────────────────────────────────────────────
create table public.favorites (
  user_id     uuid not null references auth.users (id) on delete cascade,
  venue_slug  text not null references public.venues (slug) on delete cascade on update cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, venue_slug)
);
alter table public.favorites enable row level security;
create policy "favorites: manage own" on public.favorites for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── Community chat (10 messages per member) ──────────────────────────────────
create table public.chat_messages (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  body        text not null check (char_length(btrim(body)) between 1 and 500),
  is_hidden   boolean not null default false,
  created_at  timestamptz not null default now()
);
create index chat_created_idx on public.chat_messages (created_at desc);

create or replace function public.enforce_chat_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('chat:' || new.user_id::text));
  if (select count(*) from public.chat_messages where user_id = new.user_id) >= 10 then
    raise exception 'Message limit reached (10)' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger chat_limit before insert on public.chat_messages
  for each row execute function public.enforce_chat_limit();

alter table public.chat_messages enable row level security;
create policy "chat: members read visible" on public.chat_messages for select
  using (auth.uid() is not null and (is_hidden = false or auth.uid() = user_id));
create policy "chat: post own" on public.chat_messages for insert with check (
  auth.uid() = user_id and is_hidden = false
  and exists (select 1 from public.profiles p where p.id = auth.uid() and not p.is_suspended));
create policy "chat: delete own" on public.chat_messages for delete using (auth.uid() = user_id);
create policy "chat: admin moderates" on public.chat_messages for all using (public.is_admin()) with check (public.is_admin());

-- ── Direct messages ──────────────────────────────────────────────────────────
create table public.direct_messages (
  id            uuid primary key default gen_random_uuid(),
  sender_id     uuid not null references auth.users (id) on delete cascade,
  recipient_id  uuid not null references auth.users (id) on delete cascade,
  body          text not null check (char_length(btrim(body)) between 1 and 500),
  read_at       timestamptz,
  created_at    timestamptz not null default now(),
  constraint dm_no_self check (sender_id <> recipient_id)
);
create index dm_sender_idx on public.direct_messages (sender_id, created_at);
create index dm_recipient_idx on public.direct_messages (recipient_id, created_at);

create or replace function public.enforce_dm_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if public.is_api_caller() and not public.is_admin() then
    if (to_jsonb(new) - 'read_at') <> (to_jsonb(old) - 'read_at') then
      raise exception 'Messages cannot be edited' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
create trigger dm_rules before update on public.direct_messages
  for each row execute function public.enforce_dm_rules();

create or replace function public.enforce_dm_rate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.direct_messages
       where sender_id = new.sender_id and created_at > now() - interval '1 hour') >= 60 then
    raise exception 'You are sending messages too fast' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger dm_rate before insert on public.direct_messages
  for each row execute function public.enforce_dm_rate();

alter table public.direct_messages enable row level security;
create policy "dm: read own threads" on public.direct_messages for select
  using (auth.uid() in (sender_id, recipient_id));
create policy "dm: send" on public.direct_messages for insert with check (
  auth.uid() = sender_id and read_at is null
  and exists (select 1 from public.profiles p where p.id = auth.uid() and not p.is_suspended)
  and exists (select 1 from public.profiles p where p.id = recipient_id and not p.is_suspended));
create policy "dm: recipient marks read" on public.direct_messages for update
  using (auth.uid() = recipient_id) with check (auth.uid() = recipient_id);
create policy "dm: admin reads" on public.direct_messages for select using (public.is_admin());
create policy "dm: admin deletes" on public.direct_messages for delete using (public.is_admin());

-- ── Reports ──────────────────────────────────────────────────────────────────
create table public.reports (
  id                uuid primary key default gen_random_uuid(),
  reporter_id       uuid not null references auth.users (id) on delete cascade,
  reported_user_id  uuid references auth.users (id) on delete set null,
  reason            text not null check (reason in ('inappropriate_behavior','harassment','fake_profile','spam','no_show','safety_concern','other')),
  description       text not null check (char_length(btrim(description)) between 1 and 2000),
  status            text not null default 'open' check (status in ('open','reviewing','actioned','dismissed')),
  resolution_note   text check (char_length(resolution_note) <= 2000),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create trigger reports_touch before update on public.reports
  for each row execute function public.touch_updated_at();
alter table public.reports enable row level security;
create policy "reports: file own" on public.reports for insert with check (
  auth.uid() = reporter_id and status = 'open' and resolution_note is null
  and reported_user_id is not null and reported_user_id <> auth.uid());
create policy "reports: read own" on public.reports for select using (auth.uid() = reporter_id);
create policy "reports: admin manages" on public.reports for all using (public.is_admin()) with check (public.is_admin());

-- ── Donations (pledges; no money moves through this table) ───────────────────
create table public.donations (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid references auth.users (id) on delete set null,
  donor_email   extensions.citext not null default '',
  amount_minor  bigint not null check (amount_minor between 1 and 100000000),
  currency      text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  method        text not null check (method in ('stripe','bank','card','paypal','wallets','bitcoin','crypto','online')),
  status        text not null default 'pending' check (status in ('pending','confirmed','failed','refunded')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger donations_touch before update on public.donations
  for each row execute function public.touch_updated_at();

-- The donor email always comes from the signed-in account.
create or replace function public.set_donor_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    select p.email into new.donor_email from public.profiles p where p.id = auth.uid();
    if new.donor_email is null then raise exception 'Profile not found'; end if;
  end if;
  return new;
end $$;
create trigger donations_email before insert on public.donations
  for each row execute function public.set_donor_email();

alter table public.donations enable row level security;
create policy "donations: declare own" on public.donations for insert
  with check (auth.uid() = user_id and status = 'pending');
create policy "donations: read own" on public.donations for select using (auth.uid() = user_id);
create policy "donations: admin manages" on public.donations for all using (public.is_admin()) with check (public.is_admin());

-- ── Activity log ─────────────────────────────────────────────────────────────
create table public.activity_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  action      text not null check (action ~ '^[a-z_:.-]{1,64}$'),
  created_at  timestamptz not null default now()
);
create index activity_user_idx on public.activity_log (user_id, created_at desc);
alter table public.activity_log enable row level security;
create policy "activity: append own" on public.activity_log for insert with check (auth.uid() = user_id);
create policy "activity: read own" on public.activity_log for select using (auth.uid() = user_id);
create policy "activity: admin reads" on public.activity_log for select using (public.is_admin());

-- ── Functions for the app ────────────────────────────────────────────────────
-- Names of active members, for picking a DM partner or reporting someone.
create or replace function public.member_directory()
returns table (id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.display_name from public.profiles p
  where auth.uid() is not null and not p.is_suspended and p.id <> auth.uid()
  order by p.display_name;
$$;

-- Display names for a set of user ids (chat authors, DM partners).
create or replace function public.display_names(p_ids uuid[])
returns table (id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.display_name from public.profiles p
  where auth.uid() is not null and p.id = any (p_ids[1:500]);
$$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'You must be signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;

create or replace function public.admin_list_users()
returns table (id uuid, email text, display_name text, date_of_birth date, is_suspended boolean,
               is_admin boolean, email_confirmed boolean, created_at timestamptz,
               last_sign_in_at timestamptz, bookings bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin required' using errcode = 'insufficient_privilege'; end if;
  return query
  select p.id, p.email::text, p.display_name, p.date_of_birth, p.is_suspended,
         coalesce(u.raw_app_meta_data ->> 'role' = 'admin', false), u.email_confirmed_at is not null,
         p.created_at, u.last_sign_in_at,
         (select count(*) from public.bookings b where b.user_id = p.id)
  from public.profiles p join auth.users u on u.id = p.id
  order by p.created_at desc;
end $$;

-- ── Function permissions: nothing privileged for anonymous visitors ──────────
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.is_admin(), public.age_years(date), public.is_api_caller()
  to anon, authenticated;
grant execute on function public.is_admin_account(), public.book_venue(text, date, time, integer, uuid),
  public.member_directory(), public.display_names(uuid[]), public.delete_my_account(),
  public.admin_list_users() to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon;

-- ── Seed: venues and bar locations ───────────────────────────────────────────
insert into public.venues (slug, name, description, image_url, location_url, min_age, max_age,
  active_count, total_bookings, has_locations_dropdown, age_breakdown) values
 ('mulliri','Mulliri','Popular coffee hub in Tirana, perfect for remote working, fresh pastries, and social meetups.',
  'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Mulliri+Tirane+Albania',18,60,22,310,true,'{"18-24":10,"25-35":8,"36+":4}'),
 ('moncherie','Moncherie','Cozy, vibrant espresso bar franchise loved by students and young professionals across Tirana.',
  'https://images.unsplash.com/photo-1442512595331-e89e73853f31?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=MonCherie+Tirane+Albania',18,35,18,245,true,'{"18-22":9,"23-28":6,"29-35":3}'),
 ('sophie','Sophie','Charming lounge bar and caffe offer sweet treats and vibrant social atmospheres.',
  'https://images.unsplash.com/photo-1554118811-1e0d58224f24?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Sophie+Caffe+Tirane+Albania',18,45,15,189,true,'{"18-25":7,"26-35":5,"36-45":3}'),
 ('le-cheateau','Le Chateau','Elegant lounge environment featuring fine drinks, signature cocktails, and relaxed vibes.',
  'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Le+Chateau+Tirane+Albania',21,65,27,412,false,'{"21-30":12,"31-45":10,"46+":5}'),
 ('millenium-garden','Millenium Garden','Spacious outdoor terrace garden bar along Pedonalja, ideal for large gatherings.',
  'https://dynamic-media-cdn.tripadvisor.com/media/photo-o/2f/3f/36/d5/caption.jpg?w=900&h=-1&s=1',
  'https://maps.google.com/?q=Millennium+Garden+Tirane+Albania',18,70,34,520,false,'{"18-25":14,"26-40":12,"41+":8}'),
 ('my-way','My Way - Liqeni Artificial Tirane','Scenic bar right by Tirana Artificial Lake, offering panoramic water views and great cocktails.',
  'https://images.unsplash.com/photo-1517457373958-b7bdd4587205?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=My+Way+Liqeni+Artificial+Tirane+Albania',20,50,31,380,false,'{"20-29":15,"30-40":11,"41-50":5}'),
 ('komiteti','Komiteti','Famous Kafe-Muzeum known for vintage Albanian culture, traditional raki, and artistic community.',
  'https://images.unsplash.com/photo-1514933651103-005eec06c04b?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Komiteti+Kafe+Muzeum+Tirane+Albania',21,55,25,298,false,'{"21-28":11,"29-40":9,"41-55":5}');

insert into public.venue_locations (venue_slug, name)
select v.slug, l.name
from (values ('mulliri'),('moncherie'),('sophie')) v(slug)
cross join (values ('bllok'),('drejtoria e policise'),('sheshi wilson'),('blv bajram curri'),
  ('rruga jan kukuzeli'),('rruga sami frasheri'),('rruga medar shtylla'),('zogu i zi'),
  ('rruga muhamet gjollesha'),('rruga e kavajes'),('toptani'),('rruga e elbasanit'),
  ('rruga e durresit'),('rruga e barikadave'),('don bosco'),('ali demi'),
  ('rruga hoxha tasim'),('kombinat')) l(name);

commit;
