-- Referral system for My Zikr Pro.
-- This project already has public.referral_profiles and public.referral_conversions.
-- This migration hardens the existing RPCs and keeps table access behind RLS.
create or replace function public.get_my_referral_stats()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, extensions
as $$
declare
  v_user_id uuid := auth.uid();
  v_code text;
  v_total bigint;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  insert into public.referral_profiles(user_id, referral_code)
  values (v_user_id, pg_catalog.lower(pg_catalog.substr(pg_catalog.encode(extensions.gen_random_bytes(9), 'hex'), 1, 12)))
  on conflict (user_id) do nothing;
  select referral_code into v_code from public.referral_profiles where user_id = v_user_id;
  select pg_catalog.count(*) into v_total from public.referral_conversions where inviter_id = v_user_id;
  return pg_catalog.jsonb_build_object('code', v_code, 'total', v_total);
end;
$$;
revoke all on function public.get_my_referral_stats() from public, anon;
revoke all on function public.register_referral(text, timestamptz) from public, anon;
grant execute on function public.get_my_referral_stats() to authenticated;
grant execute on function public.register_referral(text, timestamptz) to authenticated;
