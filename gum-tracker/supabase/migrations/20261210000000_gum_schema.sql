-- Gum Tracker: everything lives in its own schema, "gum", so it can share a Supabase
-- project with other apps without touching them. Nothing here reads or changes any
-- other schema's objects (it only references auth.users and calls auth.uid()).
--
-- All times are timestamptz. "Day" logic (America/Toronto) lives in the shared
-- TypeScript stats module, never in the database.

create schema if not exists gum;
comment on schema gum is 'Gum Tracker (single-user). Exposed to the API; anon has no access.';

-- Lock the schema down first: anon gets nothing, ever.
revoke all on schema gum from public, anon;
grant usage on schema gum to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function gum.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Backstop for every write path (dashboard, CSV import, Edge Function):
-- a piece can't be chewed in the future. The API enforces a tighter
-- 1-minute allowance; the database allows 5 minutes for client clock skew.
create or replace function gum.pieces_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.chewed_at > now() + interval '5 minutes' then
    raise exception 'chewed_at cannot be in the future'
      using errcode = 'check_violation',
            hint = 'Log pieces for now or an earlier time.';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- gum.pieces: one row per piece of gum
-- ---------------------------------------------------------------------------

create table gum.pieces (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  chewed_at timestamptz not null default now(),
  note text null check (char_length(note) <= 140),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table gum.pieces is 'One row per piece of gum chewed.';
comment on column gum.pieces.chewed_at is 'When the piece was chewed (may be back-dated).';
comment on column gum.pieces.created_at is 'When the piece was logged; POST /undo looks at this.';

create index pieces_user_chewed_at_idx on gum.pieces (user_id, chewed_at desc);
-- POST /undo looks up the most recently *logged* piece.
create index pieces_user_created_at_idx on gum.pieces (user_id, created_at desc);

create trigger pieces_set_updated_at
  before update on gum.pieces
  for each row execute function gum.set_updated_at();

create trigger pieces_guard
  before insert or update of chewed_at on gum.pieces
  for each row execute function gum.pieces_guard();

-- ---------------------------------------------------------------------------
-- gum.settings: one row per user
-- ---------------------------------------------------------------------------

create table gum.settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  daily_limit int not null default 8 check (daily_limit between 1 and 40),
  updated_at timestamptz not null default now()
);

create trigger settings_set_updated_at
  before update on gum.settings
  for each row execute function gum.set_updated_at();

-- ---------------------------------------------------------------------------
-- gum.rate_limits: fixed-window rate limit for the Edge Function (service role only)
-- ---------------------------------------------------------------------------

create table gum.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, window_start)
);

create or replace function gum.rate_limit_hit(p_bucket text, p_limit int, p_window_seconds int)
returns table (allowed boolean, hits int, retry_after_seconds int)
language plpgsql
set search_path = ''
as $$
declare
  v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits int;
begin
  insert into gum.rate_limits as r (bucket, window_start, hits)
  values (p_bucket, v_window, 1)
  on conflict (bucket, window_start) do update set hits = r.hits + 1
  returning r.hits into v_hits;

  -- Keep the table tiny.
  delete from gum.rate_limits where window_start < now() - interval '1 hour';

  return query select
    v_hits <= p_limit,
    v_hits,
    greatest(1, ceil(extract(epoch from (v_window + make_interval(secs => p_window_seconds) - now())))::int);
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: anon nothing; authenticated only what the RLS policies below need;
-- service_role (the Edge Function) everything in this schema.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema gum from public, anon, authenticated;
revoke all on all functions in schema gum from public, anon, authenticated;
alter default privileges in schema gum revoke all on tables from public, anon, authenticated;
alter default privileges in schema gum revoke all on functions from public, anon, authenticated;

grant select, insert, update, delete on table gum.pieces to authenticated;
grant select, insert, update, delete on table gum.settings to authenticated;
-- gum.rate_limits and gum.rate_limit_hit: no grants to authenticated.

grant all on all tables in schema gum to service_role;
grant execute on function gum.rate_limit_hit(text, int, int) to service_role;

-- ---------------------------------------------------------------------------
-- Row Level Security: a signed-in user sees and changes only their own rows.
-- ---------------------------------------------------------------------------

alter table gum.pieces enable row level security;
alter table gum.settings enable row level security;
alter table gum.rate_limits enable row level security; -- no policies: only service_role (bypasses RLS)

create policy "pieces: select own" on gum.pieces
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "pieces: insert own" on gum.pieces
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "pieces: update own" on gum.pieces
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "pieces: delete own" on gum.pieces
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy "settings: select own" on gum.settings
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "settings: insert own" on gum.settings
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "settings: update own" on gum.settings
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "settings: delete own" on gum.settings
  for delete to authenticated using ((select auth.uid()) = user_id);
