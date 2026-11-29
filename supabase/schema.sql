-- My Zikr Pro: private push subscriptions and daily prayer-time cache.
create extension if not exists pgcrypto;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  installation_id uuid not null unique,
  subscription jsonb not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  timezone text not null,
  method integer not null default 3,
  prayer_date date,
  fajr_time time,
  maghrib_time time,
  sent_fajr_date date,
  sent_maghrib_date date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;
-- No anon/authenticated policies: only the Edge Function service role can read/write subscriptions.
