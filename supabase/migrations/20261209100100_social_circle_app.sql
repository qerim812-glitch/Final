-- Social Circle: adapt the schema to the app's features and seed its data.

-- Venues: fields the app shows and the admin edits.
alter table public.venues
  add column if not exists active_count integer not null default 0 check (active_count >= 0),
  add column if not exists total_bookings integer not null default 0 check (total_bookings >= 0),
  add column if not exists has_locations_dropdown boolean not null default false,
  add column if not exists age_breakdown jsonb not null default '{}'::jsonb;
alter table public.venues add constraint venues_urls_http
  check (coalesce(image_url, 'https://') ~ '^https?://' and coalesce(location_url, 'https://') ~ '^https?://')
  not valid;

-- Site is 18+ (enforced at signup), so Mulliri's old 16 becomes 18.
insert into public.venues (slug, name, description, image_url, location_url, min_age, max_age, capacity,
  active_count, total_bookings, has_locations_dropdown, age_breakdown, is_active) values
 ('mulliri','Mulliri','Popular coffee hub in Tirana, perfect for remote working, fresh pastries, and social meetups.',
  'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Mulliri+Tirane+Albania',18,60,100,22,310,true,'{"18-24":10,"25-35":8,"36+":4}',true),
 ('moncherie','Moncherie','Cozy, vibrant espresso bar franchise loved by students and young professionals across Tirana.',
  'https://images.unsplash.com/photo-1442512595331-e89e73853f31?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=MonCherie+Tirane+Albania',18,35,100,18,245,true,'{"18-22":9,"23-28":6,"29-35":3}',true),
 ('sophie','Sophie','Charming lounge bar and caffe offer sweet treats and vibrant social atmospheres.',
  'https://images.unsplash.com/photo-1554118811-1e0d58224f24?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Sophie+Caffe+Tirane+Albania',18,45,100,15,189,true,'{"18-25":7,"26-35":5,"36-45":3}',true),
 ('le-cheateau','Le Chateau','Elegant lounge environment featuring fine drinks, signature cocktails, and relaxed vibes.',
  'https://images.unsplash.com/photo-1510812431401-41d2bd2722f3?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Le+Chateau+Tirane+Albania',21,65,100,27,412,false,'{"21-30":12,"31-45":10,"46+":5}',true),
 ('millenium-garden','Millenium Garden','Spacious outdoor terrace garden bar along Pedonalja, ideal for large gatherings.',
  'https://dynamic-media-cdn.tripadvisor.com/media/photo-o/2f/3f/36/d5/caption.jpg?w=900&h=-1&s=1',
  'https://maps.google.com/?q=Millennium+Garden+Tirane+Albania',18,70,150,34,520,false,'{"18-25":14,"26-40":12,"41+":8}',true),
 ('my-way','My Way - Liqeni Artificial Tirane','Scenic bar right by Tirana Artificial Lake, offering panoramic water views and great cocktails.',
  'https://images.unsplash.com/photo-1517457373958-b7bdd4587205?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=My+Way+Liqeni+Artificial+Tirane+Albania',20,50,100,31,380,false,'{"20-29":15,"30-40":11,"41-50":5}',true),
 ('komiteti','Komiteti','Famous Kafe-Muzeum known for vintage Albanian culture, traditional raki, and artistic community.',
  'https://images.unsplash.com/photo-1514933651103-005eec06c04b?auto=format&fit=crop&w=600&q=80',
  'https://maps.google.com/?q=Komiteti+Kafe+Muzeum+Tirane+Albania',21,55,100,25,298,false,'{"21-28":11,"29-40":9,"41-55":5}',true)
on conflict (slug) do nothing;

insert into public.venue_locations (venue_slug, name)
select v.slug, l.name from (values ('mulliri'),('moncherie'),('sophie')) v(slug)
cross join (values ('bllok'),('drejtoria e policise'),('sheshi wilson'),('blv bajram curri'),
  ('rruga jan kukuzeli'),('rruga sami frasheri'),('rruga medar shtylla'),('zogu i zi'),
  ('rruga muhamet gjollesha'),('rruga e kavajes'),('toptani'),('rruga e elbasanit'),
  ('rruga e durresit'),('rruga e barikadave'),('don bosco'),('ali demi'),
  ('rruga hoxha tasim'),('kombinat')) l(name)
on conflict (venue_slug, name) do nothing;

-- Community (site-wide) chat: venue_slug null, 10 messages per member.
alter table public.chat_messages alter column venue_slug drop not null;
create or replace function public.enforce_community_chat_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.venue_slug is null and (
     select count(*) from public.chat_messages where user_id = new.user_id and venue_slug is null) >= 10 then
    raise exception 'Message limit reached (10)' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke execute on function public.enforce_community_chat_limit() from public, anon, authenticated;
drop trigger if exists chat_community_limit on public.chat_messages;
create trigger chat_community_limit before insert on public.chat_messages
  for each row execute function public.enforce_community_chat_limit();
drop policy if exists "chat: post community" on public.chat_messages;
create policy "chat: post community" on public.chat_messages for insert with check (
  venue_slug is null and auth.uid() = user_id and is_hidden = false
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_suspended = false));

-- Report reasons and donation methods the app offers.
alter table public.reports drop constraint reports_reason_check;
alter table public.reports add constraint reports_reason_check check (reason = any (array[
  'inappropriate_behavior','spam','harassment','fake_profile','safety_concern','no_show','other']));
alter table public.donations drop constraint donations_method_check;
alter table public.donations add constraint donations_method_check check (method = any (array[
  'bank_transfer','card','other','stripe','bank','paypal','wallets','bitcoin','crypto','online']));

-- Member directory for DMs/reports: names only, signed-in users only.
create or replace function public.member_directory()
returns table (id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select p.id, coalesce(p.display_name, 'Member ' || left(p.id::text, 8))
  from public.profiles p
  where auth.uid() is not null and p.is_suspended = false
  order by 2;
$$;
revoke execute on function public.member_directory() from public, anon;
grant execute on function public.member_directory() to authenticated;

-- Self-service account deletion (cascades to the user's rows).
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'You must be signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Admin: list every member with booking counts (admin + MFA only).
create or replace function public.admin_list_users()
returns table (id uuid, email text, display_name text, date_of_birth date, is_suspended boolean,
               is_admin boolean, created_at timestamptz, last_sign_in_at timestamptz, bookings bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin required' using errcode = 'insufficient_privilege'; end if;
  return query
  select p.id, p.email::text, p.display_name, p.date_of_birth, p.is_suspended,
         coalesce(u.raw_app_meta_data ->> 'role' = 'admin', false), p.created_at, u.last_sign_in_at,
         (select count(*) from public.bookings b where b.user_id = p.id)
  from public.profiles p join auth.users u on u.id = p.id
  order by p.created_at desc;
end $$;
revoke execute on function public.admin_list_users() from public, anon;
grant execute on function public.admin_list_users() to authenticated;
