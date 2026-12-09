-- Second admin. The live account was promoted directly; this keeps the
-- allowlist (used on email confirmation) in step for fresh databases.
insert into public.admin_allowlist (email) values ('mexhidara1@gmail.com') on conflict do nothing;
