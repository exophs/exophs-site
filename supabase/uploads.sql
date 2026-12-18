-- Run in the Supabase SQL editor. Safe to run again after updates.
-- Everything here is only reachable with the service role key (through /api and middleware.js).

create extension if not exists pgcrypto with schema extensions;

-- Extra details for files in storage. A missing row just means no extras.
create table if not exists public.upload_info (
    name     text primary key,
    original text not null
);
alter table public.upload_info
    add column if not exists expires_at    timestamptz,
    add column if not exists password_hash text,
    add column if not exists opens_left    int,
    add column if not exists fails         int not null default 0,
    add column if not exists last_fail     timestamptz;

create table if not exists public.short_links (
    code       text primary key,
    url        text not null,
    created_at timestamptz not null default now()
);

-- One row per day, item and country. No IPs or user agents are kept.
-- Deleted items are merged into the id '' so totals don't drop.
create table if not exists public.upload_hits (
    day     date not null,
    kind    text not null check (kind in ('file', 'link')),
    id      text not null,
    country text not null,
    count   bigint not null default 0,
    primary key (kind, id, day, country)
);
create index if not exists upload_hits_day on public.upload_hits (day);

create table if not exists public.upload_settings (
    id                int primary key default 1 check (id = 1),
    embed_enabled     boolean not null default false,
    embed_title       text not null default '{name}',
    embed_description text not null default '{size} · {date}',
    embed_color       text not null default '#cba6f7'
);
-- Seconds until new uploads expire, 0 for never.
alter table public.upload_settings add column if not exists default_ttl int not null default 0;
insert into public.upload_settings (id) values (1) on conflict do nothing;

alter table public.upload_info enable row level security;
alter table public.short_links enable row level security;
alter table public.upload_hits enable row level security;
alter table public.upload_settings enable row level security;

-- Every file that can still be opened. Storage is the source of truth.
create or replace view public.upload_files with (security_invoker = true) as
    select o.name,
           coalesce(i.original, o.name) as original,
           coalesce((o.metadata->>'size')::bigint, 0) as size,
           coalesce(o.metadata->>'mimetype', '') as type,
           o.created_at as created,
           o.bucket_id = 'site-uploads-private' as private,
           i.expires_at, i.password_hash, i.opens_left
    from storage.objects o
    left join public.upload_info i on i.name = o.name
    where o.bucket_id in ('site-uploads', 'site-uploads-private')
      and o.name not like '.%'
      and (i.expires_at is null or i.expires_at > now());

create or replace function public.upload_list(q text, sort text, lim int, off int)
returns json language sql stable set search_path = '' as $$
    select coalesce(json_agg(t), '[]'::json) from (
        select f.name, f.original, f.size, f.type, f.created, f.private, f.expires_at,
               f.password_hash is not null as has_password, f.opens_left,
               coalesce(h.views, 0) as views
        from public.upload_files f
        left join (
            select id, sum(count) as views from public.upload_hits where kind = 'file' group by id
        ) h on h.id = f.name
        where q = '' or position(lower(q) in lower(f.original || ' ' || f.name)) > 0
        order by
            case when sort = 'largest' then f.size end desc nulls last,
            case when sort = 'views' then h.views end desc nulls last,
            case when sort = 'name' then lower(f.original) end asc,
            case when sort = 'oldest' then f.created end asc,
            f.created desc, f.name
        limit lim offset off
    ) t
$$;

-- Remembers a new upload. A null ttl means the default from settings.
create or replace function public.upload_register(file_name text, original_name text, ttl int)
returns void language sql set search_path = '' as $$
    insert into public.upload_info (name, original, expires_at)
    select file_name, coalesce(nullif(original_name, ''), file_name),
           case when coalesce(ttl, s.default_ttl) > 0 then now() + coalesce(ttl, s.default_ttl) * interval '1 second' end
    from public.upload_settings s
$$;

-- Changes only the keys present: original, ttl (0 = never), password ('' = none), opens (null = no limit).
-- Returns whether the file now belongs in the private bucket.
create or replace function public.upload_update(file_name text, changes jsonb)
returns boolean language sql set search_path = '' as $$
    insert into public.upload_info (name, original) values (file_name, file_name) on conflict do nothing;
    update public.upload_info set
        original = case when changes->>'original' <> '' then changes->>'original' else original end,
        expires_at = case when not changes ? 'ttl' then expires_at
                          when (changes->>'ttl')::int > 0 then now() + (changes->>'ttl')::int * interval '1 second' end,
        password_hash = case when not changes ? 'password' then password_hash
                             when changes->>'password' <> '' then extensions.crypt(changes->>'password', extensions.gen_salt('bf', 8)) end,
        fails = case when changes ? 'password' then 0 else fails end,
        opens_left = case when changes ? 'opens' then (changes->>'opens')::int else opens_left end
    where name = file_name
    returning password_hash is not null or opens_left is not null
$$;

-- Moves everything known about old ids to new_id. Used for renames and deletes.
create or replace function public.upload_merge_hits(hit_kind text, old_ids text[], new_id text)
returns void language sql set search_path = '' as $$
    insert into public.upload_hits as h (day, kind, id, country, count)
    select day, kind, new_id, country, sum(count) from public.upload_hits
    where kind = hit_kind and id = any(old_ids) and id <> new_id group by day, kind, country
    on conflict (kind, id, day, country) do update set count = h.count + excluded.count;
    delete from public.upload_hits where kind = hit_kind and id = any(old_ids) and id <> new_id;
$$;

create or replace function public.upload_rename(old_name text, new_name text)
returns void language sql set search_path = '' as $$
    delete from public.upload_info where name = new_name;
    update public.upload_info set name = new_name where name = old_name;
    select public.upload_merge_hits('file', array[old_name], new_name);
$$;

create or replace function public.upload_forget(hit_kind text, ids text[])
returns void language sql set search_path = '' as $$
    delete from public.upload_info where hit_kind = 'file' and name = any(ids);
    delete from public.short_links where hit_kind = 'link' and code = any(ids);
    select public.upload_merge_hits(hit_kind, ids, '');
$$;

create or replace function public.upload_expired()
returns json language sql stable set search_path = '' as $$
    select coalesce(json_agg(t.name), '[]'::json) from (
        select o.name from storage.objects o join public.upload_info i on i.name = o.name
        where o.bucket_id in ('site-uploads', 'site-uploads-private') and i.expires_at <= now()
        limit 200
    ) t
$$;

create or replace function public.upload_links()
returns json language sql stable set search_path = '' as $$
    select coalesce(json_agg(t), '[]'::json) from (
        select l.code, l.url, l.created_at as created,
               coalesce((select sum(count) from public.upload_hits where kind = 'link' and id = l.code), 0) as clicks
        from public.short_links l
        order by l.created_at desc
    ) t
$$;

create or replace function public.upload_count(hit_kind text, hit_id text, hit_country text)
returns void language sql set search_path = '' as $$
    insert into public.upload_hits as h (day, kind, id, country, count)
    values ((now() at time zone 'utc')::date, hit_kind, hit_id, hit_country, 1)
    on conflict (kind, id, day, country) do update set count = h.count + 1
$$;

-- Looks up what /s/<id> or /u/<id> should do and counts the visit. Null if it doesn't exist.
-- Private files are counted by upload_unlock instead.
create or replace function public.upload_visit(hit_kind text, hit_id text, hit_country text, counted boolean)
returns json language plpgsql set search_path = '' as $$
declare found_item json;
begin
    if hit_kind = 'link' then
        select json_build_object('url', url) into found_item from public.short_links where code = hit_id;
    else
        -- stamp changes with the password, which ends older unlocks
        select json_build_object('type', type, 'size', size, 'private', private,
                                 'has_password', password_hash is not null, 'opens_left', opens_left,
                                 'stamp', md5(coalesce(password_hash, '')))
        into found_item from public.upload_files where name = hit_id;
    end if;
    if found_item is not null and counted and coalesce(found_item->>'private', 'false') = 'false' then
        perform public.upload_count(hit_kind, hit_id, hit_country);
    end if;
    return found_item;
end
$$;

-- Checks the password and uses up one open. Returns ok, wrong, locked or gone.
create or replace function public.upload_unlock(file_name text, attempt text, hit_country text)
returns text language plpgsql set search_path = '' as $$
declare f public.upload_info;
begin
    select * into f from public.upload_info where name = file_name for update;
    if f is null or f.expires_at <= now() or f.opens_left <= 0 then return 'gone'; end if;
    if f.password_hash is not null then
        if f.last_fail < now() - interval '1 hour' then f.fails := 0; end if;
        if f.fails >= 20 then return 'locked'; end if;
        if extensions.crypt(attempt, f.password_hash) is distinct from f.password_hash then
            update public.upload_info set fails = f.fails + 1, last_fail = now() where name = file_name;
            return 'wrong';
        end if;
    end if;
    -- After the last open, the file stays an hour for whoever just opened it.
    update public.upload_info set
        fails = 0,
        opens_left = f.opens_left - 1,
        expires_at = case when f.opens_left = 1 then least(f.expires_at, now() + interval '1 hour') else f.expires_at end
    where name = file_name;
    perform public.upload_count('file', file_name, hit_country);
    return 'ok';
end
$$;

-- What a chat app needs to draw an embed, or null when embeds are off.
create or replace function public.upload_embed(file_name text)
returns json language sql stable set search_path = '' as $$
    select json_build_object(
        'title', s.embed_title, 'description', s.embed_description, 'color', s.embed_color,
        'original', f.original, 'size', f.size, 'type', f.type, 'created', f.created)
    from public.upload_settings s join public.upload_files f on f.name = file_name and not f.private
    where s.embed_enabled
$$;

create or replace function public.upload_stats(days int)
returns json language sql stable set search_path = '' as $$
    with today as (select (now() at time zone 'utc')::date as d),
    files as (select *, (created at time zone 'utc')::date as day from public.upload_files),
    hits as (select h.* from public.upload_hits h, today where h.day > today.d - days)
    select json_build_object(
        'files', (select count(*) from files),
        'bytes', (select coalesce(sum(size), 0) from files),
        'project_bytes', (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects),
        'links', (select count(*) from public.short_links),
        'views_total', (select coalesce(sum(count), 0) from public.upload_hits where kind = 'file'),
        'clicks_total', (select coalesce(sum(count), 0) from public.upload_hits where kind = 'link'),
        'daily', (select json_agg(t order by t.day) from (
            select g::date as day,
                   (select coalesce(sum(count), 0) from hits where hits.day = g::date and kind = 'file') as views,
                   (select coalesce(sum(count), 0) from hits where hits.day = g::date and kind = 'link') as clicks,
                   (select count(*) from files where files.day = g::date) as uploads
            from today, generate_series(today.d - days + 1, today.d, interval '1 day') g) t),
        'types', (select coalesce(json_agg(t), '[]'::json) from (
            select case when type like 'image/%' then 'images' when type like 'video/%' then 'videos'
                        when type like 'audio/%' then 'audio' when type like 'text/%' then 'text'
                        else 'other' end as label, count(*) as files, sum(size) as bytes
            from files group by 1 order by bytes desc) t),
        'top_files', (select coalesce(json_agg(t), '[]'::json) from (
            select f.name, f.original as label, sum(h.count) as count
            from hits h join files f on f.name = h.id where h.kind = 'file'
            group by 1, 2 order by count desc, f.name limit 8) t),
        'top_links', (select coalesce(json_agg(t), '[]'::json) from (
            select l.code as label, sum(h.count) as count
            from hits h join public.short_links l on l.code = h.id where h.kind = 'link'
            group by 1 order by count desc, l.code limit 8) t),
        'countries', (select coalesce(json_agg(t), '[]'::json) from (
            select country as label, sum(count) as count from hits
            group by 1 order by count desc, country limit 8) t)
    )
$$;

-- Lock everything above to the service role.
revoke all on public.upload_info, public.short_links, public.upload_hits, public.upload_settings, public.upload_files
    from public, anon, authenticated;
grant all on public.upload_info, public.short_links, public.upload_hits, public.upload_settings to service_role;
grant select on public.upload_files to service_role;

do $$
declare f regprocedure;
begin
    for f in select p.oid::regprocedure from pg_proc p
             where p.pronamespace = 'public'::regnamespace and p.proname like 'upload\_%' loop
        execute format('revoke execute on function %s from public, anon, authenticated', f);
        execute format('grant execute on function %s to service_role', f);
    end loop;
end
$$;
