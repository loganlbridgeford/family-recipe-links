-- Make recipe-photos private and lock it to the x-family-code header from 004.
-- Deploy the JS that shows photos through signed URLs (web and iPhone) BEFORE this.
-- Safe to re-run. Moves and deletes no files.

insert into storage.buckets (id, name, public)
values ('recipe-photos', 'recipe-photos', false)
on conflict (id) do update set public = false;

-- Photos uploaded before per-household folders sit at the bucket root.
-- The recipe rows that point at them say which household owns each one.
create table if not exists private.recipe_photo_owners (
  name text not null,
  household_id uuid not null references public.households(id) on delete cascade,
  primary key (name, household_id)
);
revoke all on private.recipe_photo_owners from public, anon, authenticated;

insert into private.recipe_photo_owners (name, household_id)
select distinct o.name, r.household_id
from storage.objects o
join public.recipes r
  on o.name in (
    regexp_replace(r.photo_url, '^.*/recipe-photos/|\?.*$', '', 'g'),
    regexp_replace(r.photo_url_back, '^.*/recipe-photos/|\?.*$', '', 'g')
  )
where o.bucket_id = 'recipe-photos'
  and o.name not like '%/%'
  and r.household_id is not null
on conflict do nothing;

create or replace function private.can_use_recipe_photo(object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    split_part(object_name, '/', 1) = private.current_family_id()::text
    or exists (
      select 1
      from private.recipe_photo_owners p
      where p.name = object_name
        and p.household_id = private.current_family_id()
    ),
    false
  );
$$;

revoke all on function private.can_use_recipe_photo(text) from public;
grant execute on function private.can_use_recipe_photo(text) to anon, authenticated;

do $$
declare r record;
begin
  for r in
    select policyname
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and concat(qual, with_check) like '%recipe-photos%'
  loop
    execute format('drop policy if exists %I on storage.objects', r.policyname);
  end loop;
end $$;

create policy "recipe_photos_select_own"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'recipe-photos' and private.can_use_recipe_photo(name));

create policy "recipe_photos_insert_own"
  on storage.objects for insert
  to anon, authenticated
  with check (
    bucket_id = 'recipe-photos'
    and split_part(name, '/', 1) = private.current_family_id()::text
  );

create policy "recipe_photos_delete_own"
  on storage.objects for delete
  to anon, authenticated
  using (bucket_id = 'recipe-photos' and private.can_use_recipe_photo(name));
