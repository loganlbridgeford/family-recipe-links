-- Permanently delete the household that matches the x-family-code header.
-- Run in the Supabase SQL editor after 004_rls_family_code.sql.
-- Safe to re-run. Does not delete any household until the app calls the function.
-- Direct deletes from storage.objects are blocked unless storage.allow_delete_query is true.

create or replace function private.recipe_photo_object_name(value text)
returns text
language sql
immutable
as $$
  select case
    when value is null or btrim(value) = '' then null
    when value ~* '^https?://' then nullif(
      regexp_replace(
        split_part(value, '?', 1),
        '^.*/recipe-photos/',
        ''
      ),
      split_part(value, '?', 1)
    )
    else btrim(value)
  end;
$$;

revoke all on function private.recipe_photo_object_name(text) from public;
grant execute on function private.recipe_photo_object_name(text) to anon, authenticated;

create or replace function public.delete_household(p_confirm text)
returns jsonb
language plpgsql
security definer
set search_path = public, private, storage
as $$
declare
  hid uuid;
  household_name text;
  household_code text;
  typed text;
  photo_names text[] := '{}';
  extra_names text[] := '{}';
begin
  hid := private.current_family_id();
  if hid is null then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  select h.name,
         upper(trim(coalesce(nullif(h.invite_code, ''), h.slug, '')))
    into household_name, household_code
  from public.households h
  where h.id = hid;

  if household_name is null then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  typed := lower(trim(coalesce(p_confirm, '')));
  if typed = ''
     or (
       typed <> lower(trim(household_name))
       and typed <> lower(household_code)
     ) then
    raise exception 'confirm mismatch' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct photo_name), '{}')
    into photo_names
  from (
    select private.recipe_photo_object_name(r.photo_url) as photo_name
    from public.recipes r
    where r.household_id = hid
    union
    select private.recipe_photo_object_name(r.photo_url_back)
    from public.recipes r
    where r.household_id = hid
    union
    select o.name
    from storage.objects o
    where o.bucket_id = 'recipe-photos'
      and split_part(o.name, '/', 1) = hid::text
  ) photos
  where photo_name is not null
    and photo_name <> '';

  if to_regclass('private.recipe_photo_owners') is not null then
    execute
      'select coalesce(array_agg(distinct name), ''{}'') from private.recipe_photo_owners where household_id = $1'
      into extra_names
      using hid;
    photo_names := photo_names || extra_names;
  end if;

  perform set_config('storage.allow_delete_query', 'true', true);

  delete from storage.objects o
  where o.bucket_id = 'recipe-photos'
    and (
      o.name = any (photo_names)
      or split_part(o.name, '/', 1) = hid::text
    );

  if to_regclass('private.recipe_photo_owners') is not null then
    delete from private.recipe_photo_owners
    where household_id = hid;
  end if;

  if to_regclass('public.chore_checks') is not null then
    execute 'delete from public.chore_checks where household_id = $1' using hid;
  end if;
  if to_regclass('public.chores') is not null then
    execute 'delete from public.chores where household_id = $1' using hid;
  end if;
  if to_regclass('public.kids') is not null then
    execute 'delete from public.kids where household_id = $1' using hid;
  end if;

  delete from public.recipes where household_id = hid;
  delete from public.households where id = hid;

  return jsonb_build_object('deleted', true, 'photos', to_jsonb(photo_names));
end;
$$;

revoke all on function public.delete_household(text) from public;
grant execute on function public.delete_household(text) to anon, authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'recipe_photos_delete_own'
  ) then
    create policy "recipe_photos_delete_own"
      on storage.objects for delete
      to anon, authenticated
      using (
        bucket_id = 'recipe-photos'
        and private.current_family_id() is not null
        and (
          split_part(name, '/', 1) = private.current_family_id()::text
          or exists (
            select 1
            from public.recipes r
            where r.household_id = private.current_family_id()
              and name in (
                private.recipe_photo_object_name(r.photo_url),
                private.recipe_photo_object_name(r.photo_url_back)
              )
          )
        )
      );
  end if;
end $$;
