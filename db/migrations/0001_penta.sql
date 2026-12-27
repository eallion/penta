-- Penta gallery schema. Idempotent: safe to re-run on every deployment.
-- The eallion database is shared by several projects, so every object uses the penta_ prefix.

create table if not exists public.penta_pentas (
  id integer primary key,
  hero_id text not null default '',
  name text not null default '',
  champion text not null,
  title text not null default '',
  map text not null default '',
  date text not null,
  date_ts timestamptz not null,
  year integer not null,
  screenshot text,
  image_url text not null,
  blob_key text,
  is_public boolean not null default true,
  data json not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create sequence if not exists public.penta_pentas_id_seq;
alter table public.penta_pentas alter column id set default nextval('public.penta_pentas_id_seq');
alter sequence public.penta_pentas_id_seq owned by public.penta_pentas.id;

create index if not exists penta_pentas_public_date_desc_idx
  on public.penta_pentas (date_ts desc, id asc) where is_public;
create index if not exists penta_pentas_public_date_asc_idx
  on public.penta_pentas (date_ts asc, id asc) where is_public;
create index if not exists penta_pentas_champion_idx
  on public.penta_pentas (champion) where is_public;
create index if not exists penta_pentas_year_idx
  on public.penta_pentas (year) where is_public;
create index if not exists penta_pentas_map_idx
  on public.penta_pentas (map) where is_public;
create index if not exists penta_pentas_title_idx
  on public.penta_pentas (title) where is_public;
create index if not exists penta_pentas_name_idx
  on public.penta_pentas (name) where is_public;
create index if not exists penta_pentas_blob_key_idx
  on public.penta_pentas (blob_key) where blob_key is not null;

create table if not exists public.penta_settings (
  key text primary key,
  value json not null default '{}'::json,
  updated_at timestamptz not null default now()
);

create or replace function public.penta_next_id()
returns integer
language sql
volatile
as $$
  select nextval('public.penta_pentas_id_seq')::integer;
$$;

create or replace function public.penta_set_sequence(p_value integer)
returns integer
language sql
volatile
as $$
  select setval('public.penta_pentas_id_seq', greatest(coalesce(p_value, 1), 1), false)::integer;
$$;

create or replace function public.penta_count_pentas(
  p_champion text default null,
  p_year integer default null,
  p_map text default null,
  p_title text default null,
  p_name text default null
)
returns integer
language sql
stable
as $$
  select count(*)::integer
  from public.penta_pentas
  where is_public
    and (p_champion is null or champion = p_champion)
    and (p_year is null or year = p_year)
    and (p_map is null or map = p_map)
    and (p_title is null or title = p_title)
    and (p_name is null or name = p_name);
$$;

create or replace function public.penta_random_penta()
returns setof json
language sql
stable
as $$
  select data from public.penta_pentas where is_public order by random() limit 1;
$$;

alter table public.penta_pentas enable row level security;
alter table public.penta_settings enable row level security;

grant select, insert, update, delete on table public.penta_pentas to service_role;
grant select, insert, update, delete on table public.penta_settings to service_role;
grant usage, select, update on sequence public.penta_pentas_id_seq to service_role;
grant execute on function public.penta_next_id() to service_role;
grant execute on function public.penta_set_sequence(integer) to service_role;
grant execute on function public.penta_count_pentas(text, integer, text, text, text) to service_role;
grant execute on function public.penta_random_penta() to service_role;
