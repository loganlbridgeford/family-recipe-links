#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGBIN="${PGBIN:-/opt/homebrew/opt/postgresql@16/bin}"
DATADIR="${DATADIR:-/tmp/fp-household-delete-pg}"
PORT="${PGPORT:-55432}"
export PATH="$PGBIN:$PATH"

if [ ! -x "$PGBIN/psql" ]; then
  echo "psql not found at $PGBIN" >&2
  exit 1
fi

if [ -d "$DATADIR" ]; then
  "$PGBIN/pg_ctl" -D "$DATADIR" stop -m fast >/dev/null 2>&1 || true
  rm -rf "$DATADIR"
fi

"$PGBIN/initdb" -D "$DATADIR" --locale=en_US.UTF-8 -E UTF-8 >/dev/null
"$PGBIN/pg_ctl" -D "$DATADIR" -o "-p $PORT" -l "$DATADIR/logfile" start >/dev/null
cleanup() {
  "$PGBIN/pg_ctl" -D "$DATADIR" stop -m fast >/dev/null 2>&1 || true
}
trap cleanup EXIT

psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
create role anon nologin;
create role authenticated nologin;
create schema private;
create schema storage;

create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text,
  name text
);

create or replace function storage.protect_delete()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('storage.allow_delete_query', true), 'false') != 'true' then
    raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.'
      using errcode = '42501';
  end if;
  return null;
end;
$$;

create trigger protect_objects_delete
  before delete on storage.objects
  for each statement execute function storage.protect_delete();

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique,
  invite_code text,
  created_at timestamptz not null default now()
);

create table public.household_members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  display_name text not null
);

create table public.recipes (
  id bigserial primary key,
  name text,
  household_id uuid references public.households(id),
  photo_url text,
  photo_url_back text
);

create table public.meal_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  week_start date not null
);
SQL

psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 -f "$ROOT/supabase/004_rls_family_code.sql" >/dev/null
psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 -f "$ROOT/supabase/008_household_delete.sql" >/dev/null

psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
insert into public.households (id, name, slug, invite_code) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Throwaway Kitchen', 'TESTAAA1', 'TESTAAA1'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Keep Kitchen', 'TESTBBB2', 'TESTBBB2');

insert into public.household_members (household_id, display_name) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Ada'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Bea');

insert into public.recipes (name, household_id, photo_url, photo_url_back) values
  ('Soup', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/front.jpg', 'legacy-back.jpg'),
  ('Pie', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/pie.jpg', null);

insert into public.meal_plans (household_id, week_start) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '2026-12-28'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '2026-12-28');

insert into storage.objects (bucket_id, name) values
  ('recipe-photos', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/front.jpg'),
  ('recipe-photos', 'legacy-back.jpg'),
  ('recipe-photos', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/pie.jpg');
SQL

echo "wrong confirm must fail"
if psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
select set_config('request.headers', '{"x-family-code":"TESTAAA1"}', false);
select public.delete_household('nope');
SQL
then
  echo "expected confirm mismatch" >&2
  exit 1
fi

echo "missing family code must fail"
if psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
select set_config('request.headers', '{}', false);
select public.delete_household('Throwaway Kitchen');
SQL
then
  echo "expected unauthorized delete" >&2
  exit 1
fi

echo "matching name deletes only that household"
psql -h 127.0.0.1 -p "$PORT" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
select set_config('request.headers', '{"x-family-code":"TESTAAA1"}', false);
select public.delete_household('throwaway kitchen');

do $$
begin
  if exists (select 1 from public.households where id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') then
    raise exception 'throwaway household still present';
  end if;
  if exists (select 1 from public.recipes where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') then
    raise exception 'throwaway recipes still present';
  end if;
  if exists (select 1 from public.meal_plans where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') then
    raise exception 'throwaway meal plans still present';
  end if;
  if exists (select 1 from public.household_members where household_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') then
    raise exception 'throwaway members still present';
  end if;
  if exists (
    select 1 from storage.objects
    where name in ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/front.jpg', 'legacy-back.jpg')
  ) then
    raise exception 'throwaway photos still present';
  end if;
  if not exists (select 1 from public.households where id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb') then
    raise exception 'other household was deleted';
  end if;
  if not exists (select 1 from storage.objects where name = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/pie.jpg') then
    raise exception 'other household photo was deleted';
  end if;
end $$;
SQL

echo "sql household delete tests passed"
