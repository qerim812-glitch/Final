-- DM sending checked the recipient's profile, which senders cannot read under
-- RLS, so every DM was rejected. Answer just "is this an active member?".
create or replace function public.is_active_member(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = p_user and not is_suspended);
$$;
revoke execute on function public.is_active_member(uuid) from public, anon;
grant execute on function public.is_active_member(uuid) to authenticated;

drop policy if exists "dm: send" on public.direct_messages;
create policy "dm: send" on public.direct_messages for insert with check (
  auth.uid() = sender_id and read_at is null
  and public.is_active_member(auth.uid()) and public.is_active_member(recipient_id));
