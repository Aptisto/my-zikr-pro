-- Персональные пригласительные ссылки «Мой Зикр Pro».
-- Таблицы уже используются проектом: профиль с уникальным кодом и одна конверсия на приглашённого.
create table if not exists public.referral_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  referral_code text not null unique check (referral_code ~ '^[a-f0-9]{12}$'),
  created_at timestamptz not null default now()
);

create table if not exists public.referral_conversions (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null references auth.users(id) on delete cascade,
  invitee_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint referral_no_self_invite check (inviter_id <> invitee_id)
);

alter table public.referral_profiles enable row level security;
alter table public.referral_conversions enable row level security;
revoke all on public.referral_profiles from anon, authenticated;
revoke all on public.referral_conversions from anon, authenticated;

create or replace function public.get_my_referral_stats()
returns jsonb language plpgsql security definer
set search_path = pg_catalog, extensions
as $$
declare v_user_id uuid := auth.uid(); v_code text; v_total bigint;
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

create or replace function public.register_referral(p_code text, p_opened_at timestamptz)
returns boolean language plpgsql security definer
set search_path = pg_catalog, extensions
as $$
declare v_user_id uuid := auth.uid(); v_inviter_id uuid; v_created_at timestamptz;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_code is null or p_opened_at is null or p_code !~ '^[a-f0-9]{12}$'
     or p_opened_at > pg_catalog.now() + interval '2 minutes'
     or p_opened_at < pg_catalog.now() - interval '14 days' then return false; end if;
  select created_at into v_created_at from auth.users where id = v_user_id;
  if v_created_at is null or v_created_at < p_opened_at - interval '2 minutes'
     or v_created_at > p_opened_at + interval '14 days' then return false; end if;
  select user_id into v_inviter_id from public.referral_profiles where referral_code = pg_catalog.lower(p_code);
  if v_inviter_id is null or v_inviter_id = v_user_id then return false; end if;
  insert into public.referral_conversions(inviter_id, invitee_id)
  values (v_inviter_id, v_user_id) on conflict (invitee_id) do nothing;
  return found;
end;
$$;

revoke all on function public.get_my_referral_stats() from public, anon;
revoke all on function public.register_referral(text, timestamptz) from public, anon;
grant execute on function public.get_my_referral_stats() to authenticated;
grant execute on function public.register_referral(text, timestamptz) to authenticated;
