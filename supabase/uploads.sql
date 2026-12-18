-- Run once in the Supabase SQL editor. Safe to run again.
-- Everything here is only reachable with the service role key (through /api and middleware.js).

create table if not exists public.upload_info (
    name     text primary key,
    original text not null
);

create table if not exists public.short_links (
    code       text primary key,
    url        text not null,
    created_at timestamptz not null default now()
);

-- One row per day, item and country. No IPs or user agents are kept.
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
insert into public.upload_settings (id) values (1) on conflict do nothing;

alter table public.upload_info enable row level security;
alter table public.short_links enable row level security;
alter table public.upload_hits enable row level security;
alter table public.upload_settings enable row level security;

-- Storage is the source of truth for files; this adds the original name and views.
create or replace function public.upload_list(q text, sort text, lim int, off int)
returns json language sql stable set search_path = '' as $$
    select coalesce(json_agg(t), '[]'::json) from (
        select o.name,
               coalesce(i.original, o.name) as original,
               coalesce((o.metadata->>'size')::bigint, 0) as size,
               coalesce(o.metadata->>'mimetype', '') as type,
               o.created_at as created,
               coalesce(h.views, 0) as views
        from storage.objects o
        left join public.upload_info i on i.name = o.name
        left join (
            select id, sum(count) as views from public.upload_hits where kind = 'file' group by id
        ) h on h.id = o.name
        where o.bucket_id = 'site-uploads'
          and o.name not like '.%'
          and (q = '' or position(lower(q) in lower(coalesce(i.original, '') || ' ' || o.name)) > 0)
        order by
            case when sort = 'largest' then (o.metadata->>'size')::bigint end desc nulls last,
            case when sort = 'views' then h.views end desc nulls last,
            case when sort = 'name' then lower(coalesce(i.original, o.name)) end asc,
            case when sort = 'oldest' then o.created_at end asc,
            o.created_at desc, o.name
        limit lim offset off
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

-- Counts a visit if the item exists. Returns the target URL for short links.
create or replace function public.upload_hit(hit_kind text, hit_id text, hit_country text, counted boolean)
returns text language plpgsql set search_path = '' as $$
declare target text;
begin
    if hit_kind = 'link' then
        select url into target from public.short_links where code = hit_id;
    else
        select name into target from storage.objects where bucket_id = 'site-uploads' and name = hit_id;
    end if;
    if target is not null and counted then
        insert into public.upload_hits as h (day, kind, id, country, count)
        values ((now() at time zone 'utc')::date, hit_kind, hit_id, hit_country, 1)
        on conflict (kind, id, day, country) do update set count = h.count + 1;
    end if;
    return target;
end
$$;

-- What a chat app needs to draw an embed, or null when embeds are off.
create or replace function public.upload_embed(file_name text)
returns json language sql stable set search_path = '' as $$
    select json_build_object(
        'title', s.embed_title, 'description', s.embed_description, 'color', s.embed_color,
        'original', coalesce(i.original, o.name),
        'size', coalesce((o.metadata->>'size')::bigint, 0),
        'type', coalesce(o.metadata->>'mimetype', ''),
        'created', o.created_at)
    from public.upload_settings s
    join storage.objects o on o.bucket_id = 'site-uploads' and o.name = file_name
    left join public.upload_info i on i.name = o.name
    where s.embed_enabled
$$;

create or replace function public.upload_stats(days int)
returns json language sql stable set search_path = '' as $$
    with today as (select (now() at time zone 'utc')::date as d),
    files as (
        select o.name, coalesce(i.original, o.name) as original,
               coalesce((o.metadata->>'size')::bigint, 0) as size,
               coalesce(o.metadata->>'mimetype', '') as type,
               (o.created_at at time zone 'utc')::date as day
        from storage.objects o
        left join public.upload_info i on i.name = o.name
        where o.bucket_id = 'site-uploads' and o.name not like '.%'
    ),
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

revoke all on public.upload_info, public.short_links, public.upload_hits, public.upload_settings from anon, authenticated;
grant all on public.upload_info, public.short_links, public.upload_hits, public.upload_settings to service_role;

revoke execute on function
    public.upload_list(text, text, int, int), public.upload_links(), public.upload_hit(text, text, text, boolean),
    public.upload_embed(text), public.upload_stats(int)
from public, anon, authenticated;
grant execute on function
    public.upload_list(text, text, int, int), public.upload_links(), public.upload_hit(text, text, text, boolean),
    public.upload_embed(text), public.upload_stats(int)
to service_role;
