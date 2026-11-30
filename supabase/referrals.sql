-- Персональные пригласительные ссылки «Мой Зикр Pro».
-- Применить в Supabase SQL Editor или через миграцию.
create table if not exists public.referral_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code text not null unique check (code ~ '^[a-f0-9]{12}$'),
  created_at timestamptz not null default now()
);
create table if not exists public.referral_invites (
  invited_user_id uuid primary key references auth.users(id) on delete cascade,
  inviter_user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint referral_no_self_invite check (invited_user_id <> inviter_user_id)
);
create index if not exists referral_invites_inviter_idx on public.referral_invites (inviter_user_id);
alter table public.referral_codes enable row level security;
alter table public.referral_invites enable row level security;
revoke all on public.referral_codes from anon, authenticated;
revoke all on public.referral_invites from anon, authenticated;

create or replace function public.get_my_referral_info()
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user_id uuid := auth.uid(); v_code text; v_total bigint;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  select code into v_code from public.referral_codes where user_id = v_user_id;
  if v_code is null then
    v_code := encode(gen_random_bytes(6), 'hex');
    insert into public.referral_codes(user_id, code) values (v_user_id, v_code)
    on conflict (user_id) do nothing;
    select code into v_code from public.referral_codes where user_id = v_user_id;
  end if;
  select count(*) into v_total from public.referral_invites where inviter_user_id = v_user_id;
  return jsonb_build_object('code', v_code, 'total', v_total);
end;
$$;

create or replace function public.claim_my_referral(p_code text)
returns boolean language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user_id uuid := auth.uid(); v_inviter_id uuid; v_created_at timestamptz;
begin
  if v_user_id is null or p_code is null or length(p_code) <> 12 then return false; end if;
  select created_at into v_created_at from auth.users where id = v_user_id;
  if v_created_at is null or v_created_at < now() - interval '30 minutes' then return false; end if;
  select user_id into v_inviter_id from public.referral_codes where code = lower(p_code);
  if v_inviter_id is null or v_inviter_id = v_user_id then return false; end if;
  insert into public.referral_invites(invited_user_id, inviter_user_id)
  values (v_user_id, v_inviter_id) on conflict (invited_user_id) do nothing;
  return found;
end;
$$;
revoke all on function public.get_my_referral_info() from public, anon;
revoke all on function public.claim_my_referral(text) from public, anon;
grant execute on function public.get_my_referral_info() to authenticated;
grant execute on function public.claim_my_referral(text) to authenticated;
