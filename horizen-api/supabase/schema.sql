-- Horizen OpenFront data layer
-- All writes go through the trusted API using the Supabase service_role key.
-- No browser role receives direct table access.

create extension if not exists pgcrypto;

create table if not exists public.openfront_players (
  id uuid primary key,
  username varchar(24) not null,
  clan_tag varchar(5),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  games_played integer not null default 0 check (games_played >= 0),
  total_score bigint not null default 0 check (total_score >= 0),
  rating integer not null default 1000 check (rating >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists openfront_players_username_lower_idx
  on public.openfront_players (lower(username));

create table if not exists public.openfront_matches (
  id uuid primary key default gen_random_uuid(),
  server_match_id text unique,
  game_id text not null default 'openfront',
  map_id text,
  server_host text not null,
  winner_player_id uuid references public.openfront_players(id) on delete set null,
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  finished_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.openfront_match_players (
  match_id uuid not null references public.openfront_matches(id) on delete cascade,
  player_id uuid not null references public.openfront_players(id) on delete cascade,
  placement integer not null check (placement > 0),
  score bigint not null default 0 check (score >= 0),
  kills integer not null default 0 check (kills >= 0),
  team text,
  primary key (match_id, player_id)
);
create index if not exists openfront_match_players_player_idx
  on public.openfront_match_players (player_id, match_id desc);

create table if not exists public.openfront_lobbies (
  lobby_id text primary key,
  server_host text not null,
  region text,
  game_mode text not null default 'standard',
  map_id text,
  current_players integer not null default 0 check (current_players >= 0),
  max_players integer not null default 8 check (max_players between 1 and 256),
  status text not null default 'waiting' check (status in ('waiting','starting','in_progress','finished')),
  metadata jsonb not null default '{}'::jsonb,
  heartbeat_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists openfront_lobbies_browse_idx
  on public.openfront_lobbies (status, region, created_at desc);

alter table public.openfront_players enable row level security;
alter table public.openfront_matches enable row level security;
alter table public.openfront_match_players enable row level security;
alter table public.openfront_lobbies enable row level security;

revoke all on public.openfront_players, public.openfront_matches,
  public.openfront_match_players, public.openfront_lobbies from anon, authenticated;
grant select, insert, update, delete on public.openfront_players,
  public.openfront_matches, public.openfront_match_players,
  public.openfront_lobbies to service_role;

create or replace function public.openfront_record_match(p_match jsonb, p_players jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  new_match_id uuid;
  player jsonb;
  player_id uuid;
  player_name text;
  player_tag text;
  player_place integer;
  player_score bigint;
  player_kills integer;
  match_winner uuid;
  player_count integer;
begin
  if jsonb_typeof(p_match) <> 'object' or jsonb_typeof(p_players) <> 'array' then
    raise exception 'invalid_match_payload';
  end if;
  player_count := jsonb_array_length(p_players);
  if player_count < 1 or player_count > 256 then
    raise exception 'invalid_player_count';
  end if;

  if nullif(p_match->>'server_host','') is null then
    raise exception 'server_host_required';
  end if;

  insert into public.openfront_matches
    (server_match_id, game_id, map_id, server_host, duration_seconds)
  values
    (nullif(p_match->>'server_match_id',''),
     coalesce(nullif(p_match->>'game_id',''),'openfront'),
     nullif(p_match->>'map_id',''),
     p_match->>'server_host',
     greatest(0, coalesce((p_match->>'duration_seconds')::integer,0)))
  returning id into new_match_id;

  for player in select value from jsonb_array_elements(p_players)
  loop
    player_id := (player->>'player_id')::uuid;
    player_name := left(regexp_replace(coalesce(player->>'username','Player'), '[[:cntrl:]]', '', 'g'), 24);
    player_tag := nullif(left(regexp_replace(coalesce(player->>'clan_tag',''), '[^a-zA-Z0-9]', '', 'g'),5),'');
    player_place := (player->>'placement')::integer;
    player_score := greatest(0,coalesce((player->>'score')::bigint,0));
    player_kills := greatest(0,coalesce((player->>'kills')::integer,0));

    if player_place < 1 or player_place > player_count then
      raise exception 'invalid_placement';
    end if;

    insert into public.openfront_players(id, username, clan_tag)
      values (player_id, coalesce(nullif(player_name,''),'Player'), player_tag)
      on conflict (id) do update set
        username = excluded.username,
        clan_tag = excluded.clan_tag,
        updated_at = now();

    insert into public.openfront_match_players(match_id, player_id, placement, score, kills, team)
      values (new_match_id, player_id, player_place, player_score, player_kills, nullif(player->>'team',''));

    update public.openfront_players
      set games_played = games_played + 1,
          wins = wins + case when player_place = 1 then 1 else 0 end,
          losses = losses + case when player_place > 1 then 1 else 0 end,
          total_score = total_score + player_score,
          rating = greatest(0, rating + case when player_place = 1 then 20 when player_place = player_count then -10 else 3 end),
          updated_at = now()
      where id = player_id;

    if player_place = 1 then match_winner := player_id; end if;
  end loop;

  update public.openfront_matches set winner_player_id = match_winner where id = new_match_id;
  return jsonb_build_object('match_id', new_match_id, 'players_recorded', player_count);
end;
$$;

revoke all on function public.openfront_record_match(jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.openfront_record_match(jsonb,jsonb) to service_role;
