-- Include gender in the admin Users list.
drop function if exists public.admin_list_users();
create function public.admin_list_users()
returns table (id uuid, email text, display_name text, date_of_birth date, gender text,
               is_suspended boolean, is_admin boolean, email_confirmed boolean,
               created_at timestamptz, last_sign_in_at timestamptz, bookings bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin required' using errcode = 'insufficient_privilege'; end if;
  return query
  select p.id, p.email::text, p.display_name, p.date_of_birth, p.gender, p.is_suspended,
         coalesce(u.raw_app_meta_data ->> 'role' = 'admin', false), u.email_confirmed_at is not null,
         p.created_at, u.last_sign_in_at,
         (select count(*) from public.bookings b where b.user_id = p.id)
  from public.profiles p join auth.users u on u.id = p.id
  order by p.created_at desc;
end $$;
revoke execute on function public.admin_list_users() from public, anon;
grant execute on function public.admin_list_users() to authenticated;
