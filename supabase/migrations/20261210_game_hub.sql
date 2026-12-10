-- FunkyTalk Game Hub (Altare, Socket.IO): identity for the signed game token, match results, XP, stats.
-- The hub never reads Supabase while people play. It gets a signed token (game-token function)
-- and sends finished matches in batches (game-hub-report function). Flags stay OFF until the hub runs.

insert into public.app_flags (key, value, description) values
  ('games_hub_enabled', 'false'::jsonb, 'Show Games (Ludo, Snakes & Ladders, XO) and let game-token issue tokens. Turn on after the hub runs on Altare.'),
  ('games_hub_url', '""'::jsonb, 'Public URL of the game hub on Altare (https://...). The app connects here with Socket.IO.')
on conflict (key) do nothing;

insert into public.gamification_xp_rules (action, xp, daily_cap, once_per_ref, is_active, description)
select v.* from (values
  ('game_play', 5,  10, true, true, 'Finished a hub game with other real players (max 10 a day)'),
  ('game_win',  15, 10, true, true, 'Won a hub game (max 10 a day)')
) as v(action, xp, daily_cap, once_per_ref, is_active, description)
where not exists (select 1 from public.gamification_xp_rules r where r.action = v.action);

create table if not exists public.game_matches (
  match_id    text primary key,
  game        text not null check (game in ('xo','ludo','snakes')),
  started_at  timestamptz not null,
  ended_at    timestamptz not null,
  duration_s  int not null,
  winner_uid  uuid,
  players     jsonb not null,
  players_key text not null,
  xp_given    boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists game_matches_pair_idx on public.game_matches (players_key, ended_at desc);
alter table public.game_matches enable row level security; -- no policies: service role only

create table if not exists public.user_game_stats (
  user_id uuid not null,
  game    text not null,
  played  int  not null default 0,
  wins    int  not null default 0,
  last_played_at timestamptz,
  primary key (user_id, game)
);
alter table public.user_game_stats enable row level security;
drop policy if exists "read own game stats" on public.user_game_stats;
create policy "read own game stats" on public.user_game_stats for select to authenticated using (user_id = (select auth.uid()));

-- Everything the hub needs to know about a player, public fields only (no email, no wallet, no chats).
create or replace function public.game_identity(p_user uuid)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog','public' as $$
declare r record; v_blk jsonb;
begin
  select p.auth_user_id, coalesce(nullif(p.profile_name,''), nullif(p.username,''), 'Player') as name,
         p.avatar_url, p.country_code, coalesce(g.level,1) as lvl, p.deletion_scheduled_at, p.onboarding_complete
    into r
    from public.profiles p left join public.user_gamification g on g.user_id = p.auth_user_id
   where p.auth_user_id = p_user;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_profile'); end if;
  if r.deletion_scheduled_at is not null then return jsonb_build_object('ok', false, 'error', 'account_deleting'); end if;
  if exists (select 1 from public.user_moderation_status m
              where m.user_id = p_user and (m.expires_at is null or m.expires_at > now())
                and (m.action_type ilike '%ban%' or m.action_type ilike '%suspen%')) then
    return jsonb_build_object('ok', false, 'error', 'restricted');
  end if;
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_blk from (
    select blocked_id::text as x from public.user_blocks where blocker_id = p_user
    union select blocker_id::text from public.user_blocks where blocked_id = p_user limit 300) q;
  return jsonb_build_object('ok', true, 'uid', r.auth_user_id, 'name', r.name, 'avatar', r.avatar_url,
                            'cc', r.country_code, 'lvl', r.lvl, 'blk', v_blk);
end $$;

-- Batch of finished matches from the hub. Idempotent (match_id), validated, XP through the normal caps.
create or replace function public.game_record_matches(p_matches jsonb)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog','public' as $$
declare m jsonb; pl jsonb; v_out jsonb := '[]'::jsonb; v_id text; v_game text; v_n int; v_known int; v_key text;
        v_start timestamptz; v_end timestamptz; v_dur int; v_win uuid; v_pairs int; v_xp boolean; v_status text;
        v_uids uuid[]; v_uid uuid; v_forfeit boolean;
begin
  if jsonb_typeof(p_matches) <> 'array' or jsonb_array_length(p_matches) > 50 then
    return jsonb_build_object('ok', false, 'error', 'bad_batch');
  end if;
  for m in select * from jsonb_array_elements(p_matches) loop
    v_status := 'ok'; v_xp := false;
    begin
      v_id := m->>'match_id'; v_game := m->>'game'; v_dur := (m->>'duration_s')::int;
      v_start := (m->>'started_at')::timestamptz; v_end := (m->>'ended_at')::timestamptz;
      v_win := nullif(m->>'winner_uid','')::uuid;
      select array_agg((e->>'uid')::uuid order by (e->>'uid')::uuid) into v_uids from jsonb_array_elements(m->'players') e;
      v_n := coalesce(array_length(v_uids, 1), 0);
      if v_id is null or length(v_id) > 80 or v_game not in ('xo','ludo','snakes') then v_status := 'invalid';
      elsif v_n < 2 or v_n > 4 or (select count(distinct u) from unnest(v_uids) u) <> v_n then v_status := 'invalid';
      elsif v_dur < 20 or v_dur > 7200 or v_end < v_start or v_end > now() + interval '2 minutes' then v_status := 'invalid';
      elsif v_win is not null and not (v_win = any(v_uids)) then v_status := 'invalid';
      else
        select count(*) into v_known from public.profiles where auth_user_id = any(v_uids);
        if v_known <> v_n then v_status := 'unknown_player'; end if;
      end if;
      if v_status = 'ok' then
        v_key := array_to_string(v_uids, ',');
        select count(*) into v_pairs from public.game_matches where players_key = v_key and ended_at > now() - interval '24 hours';
        v_xp := v_pairs < 5; -- same group farming each other: no XP after 5 matches a day
        insert into public.game_matches (match_id, game, started_at, ended_at, duration_s, winner_uid, players, players_key, xp_given)
        values (v_id, v_game, v_start, v_end, v_dur, v_win, m->'players', v_key, v_xp)
        on conflict (match_id) do nothing;
        if not found then v_status := 'duplicate'; v_xp := false;
        else
          for pl in select * from jsonb_array_elements(m->'players') loop
            v_uid := (pl->>'uid')::uuid; v_forfeit := coalesce((pl->>'forfeited')::boolean, false);
            insert into public.user_game_stats (user_id, game, played, wins, last_played_at)
            values (v_uid, v_game, 1, case when v_uid = v_win then 1 else 0 end, v_end)
            on conflict (user_id, game) do update set played = user_game_stats.played + 1,
              wins = user_game_stats.wins + case when v_uid = v_win then 1 else 0 end, last_played_at = excluded.last_played_at;
            if v_xp and not v_forfeit then
              perform private.grant_xp(v_uid, 'game_play', v_id);
              if v_uid = v_win then perform private.grant_xp(v_uid, 'game_win', v_id); end if;
            end if;
          end loop;
        end if;
      end if;
    exception when others then v_status := 'error';
    end;
    v_out := v_out || jsonb_build_array(jsonb_build_object('match_id', m->>'match_id', 'status', v_status, 'xp', v_xp));
  end loop;
  return jsonb_build_object('ok', true, 'results', v_out);
end $$;

revoke all on function public.game_identity(uuid) from public, anon, authenticated;
revoke all on function public.game_record_matches(jsonb) from public, anon, authenticated;
grant execute on function public.game_identity(uuid) to service_role;
grant execute on function public.game_record_matches(jsonb) to service_role;
