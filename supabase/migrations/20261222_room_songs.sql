-- Room songs (spec: Room_Song_Sync_Spec.md): user song library on Cloudflare R2, quotas, and the one-time room hand-off.
-- Live sync (play/pause/seek/queue) is NOT here: it runs in RAM on the Altare hub. Supabase only stores the library and
-- the "current song" columns on voice_rooms, and is called by the Edge Function `room-song` (service role only).

insert into public.app_flags (key, value, description) values
  ('room_songs_enabled',          'true'::jsonb, 'Room songs kill switch'),
  ('song_free_max_library',       '5'::jsonb,    'Songs a free user can keep'),
  ('song_free_max_daily_uploads', '2'::jsonb,    'Uploads per day for a free user (India day)'),
  ('song_vip_max_library',        '20'::jsonb,   'Songs a VIP user can keep (uploads per day unlimited)'),
  ('song_max_file_mb',            '15'::jsonb,   'Max size of one song file in MB')
on conflict (key) do nothing;

alter table public.voice_rooms
  add column if not exists song_url text,
  add column if not exists song_title text,
  add column if not exists song_duration_ms bigint,
  add column if not exists song_state text not null default 'stopped' check (song_state in ('stopped','playing','paused')),
  add column if not exists song_position_ms bigint not null default 0,
  add column if not exists song_started_at timestamptz,
  add column if not exists song_uploaded_by uuid;

create table public.user_songs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  r2_key text not null unique,
  public_url text,
  duration_ms bigint not null,
  file_size_bytes bigint not null,
  status text not null default 'pending' check (status in ('pending','ready')),
  created_at timestamptz not null default now()
);
create index user_songs_user_idx on public.user_songs (user_id, created_at desc);

-- Counts reservations per India day, so deleting a song does not give the daily uploads back.
create table public.song_upload_counter (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  n integer not null default 0,
  primary key (user_id, day)
);

alter table public.user_songs enable row level security;
alter table public.song_upload_counter enable row level security;
revoke all on public.user_songs, public.song_upload_counter from anon, authenticated;

create or replace function private.is_staff_uid(p_uid uuid)
returns boolean language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select exists (select 1 from public.user_roles ur where ur.user_id = p_uid::text and ur.role in ('moderator','admin','superadmin'));
$$;

create or replace function public.song_reserve(p_user uuid, p_title text, p_ext text, p_size bigint, p_duration_ms bigint)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_title text := left(btrim(regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]', ' ', 'g')), 80);
  v_ext text := lower(coalesce(p_ext, ''));
  v_vip boolean; v_max_lib integer; v_max_daily integer; v_lib integer; v_used integer;
  v_id uuid := gen_random_uuid(); v_key text; v_day date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not private.flag_bool('room_songs_enabled', true) then return jsonb_build_object('ok', false, 'error', 'feature_off'); end if;
  if v_ext not in ('mp3','m4a','ogg') then return jsonb_build_object('ok', false, 'error', 'bad_ext'); end if;
  if p_size is null or p_size < 1 or p_size > private.screen_share_flag_int('song_max_file_mb', 15)::bigint * 1048576 then
    return jsonb_build_object('ok', false, 'error', 'bad_size', 'max_mb', private.screen_share_flag_int('song_max_file_mb', 15));
  end if;
  if p_duration_ms is null or p_duration_ms < 1000 or p_duration_ms > 1800000 then return jsonb_build_object('ok', false, 'error', 'bad_duration'); end if;
  if v_title = '' then v_title := 'Untitled'; end if;
  perform pg_advisory_xact_lock(hashtext('song:' || p_user::text));
  delete from public.user_songs where user_id = p_user and status = 'pending' and created_at < now() - interval '1 hour';
  v_vip := private.is_vip(p_user);
  v_max_lib := case when v_vip then private.screen_share_flag_int('song_vip_max_library', 20) else private.screen_share_flag_int('song_free_max_library', 5) end;
  select count(*) into v_lib from public.user_songs where user_id = p_user;
  if v_lib >= v_max_lib then return jsonb_build_object('ok', false, 'error', 'library_full', 'max', v_max_lib); end if;
  if not v_vip then
    v_max_daily := private.screen_share_flag_int('song_free_max_daily_uploads', 2);
    select n into v_used from public.song_upload_counter where user_id = p_user and day = v_day;
    if coalesce(v_used, 0) >= v_max_daily then return jsonb_build_object('ok', false, 'error', 'daily_limit', 'max', v_max_daily); end if;
  end if;
  insert into public.song_upload_counter (user_id, day, n) values (p_user, v_day, 1)
    on conflict (user_id, day) do update set n = song_upload_counter.n + 1;
  v_key := 'songs/' || p_user::text || '/' || v_id::text || '.' || v_ext;
  insert into public.user_songs (id, user_id, title, r2_key, duration_ms, file_size_bytes) values (v_id, p_user, v_title, v_key, p_duration_ms, p_size);
  return jsonb_build_object('ok', true, 'song_id', v_id, 'r2_key', v_key);
end $$;

create or replace function public.song_get(p_user uuid, p_song_id uuid)
returns jsonb language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select coalesce((select jsonb_build_object('ok', true, 'song_id', s.id, 'r2_key', s.r2_key, 'size', s.file_size_bytes, 'status', s.status)
                     from public.user_songs s where s.id = p_song_id and s.user_id = p_user),
                  jsonb_build_object('ok', false, 'error', 'not_found'));
$$;

create or replace function public.song_confirm(p_user uuid, p_song_id uuid, p_public_url text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare s public.user_songs;
begin
  update public.user_songs set status = 'ready', public_url = p_public_url
   where id = p_song_id and user_id = p_user and status = 'pending' returning * into s;
  if not found then
    select * into s from public.user_songs where id = p_song_id and user_id = p_user and status = 'ready';
    if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  end if;
  return jsonb_build_object('ok', true, 'song', jsonb_build_object('id', s.id, 'title', s.title, 'url', s.public_url, 'duration_ms', s.duration_ms, 'size', s.file_size_bytes));
end $$;

create or replace function public.song_list(p_user uuid)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare v_vip boolean := private.is_vip(p_user); v_day date := (now() at time zone 'Asia/Kolkata')::date; v_songs jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'url', public_url, 'duration_ms', duration_ms, 'size', file_size_bytes, 'created_at', created_at) order by created_at desc), '[]'::jsonb)
    into v_songs from public.user_songs where user_id = p_user and status = 'ready';
  return jsonb_build_object('ok', true, 'songs', v_songs, 'limits', jsonb_build_object(
    'vip', v_vip,
    'library_max', case when v_vip then private.screen_share_flag_int('song_vip_max_library', 20) else private.screen_share_flag_int('song_free_max_library', 5) end,
    'daily_max', case when v_vip then null else private.screen_share_flag_int('song_free_max_daily_uploads', 2) end,
    'daily_used', coalesce((select n from public.song_upload_counter where user_id = p_user and day = v_day), 0),
    'max_file_mb', private.screen_share_flag_int('song_max_file_mb', 15)));
end $$;

create or replace function public.song_delete(p_user uuid, p_song_id uuid)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare s public.user_songs;
begin
  select * into s from public.user_songs where id = p_song_id and user_id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if s.public_url is not null and exists (select 1 from public.voice_rooms where ended_at is null and song_url = s.public_url) then
    return jsonb_build_object('ok', false, 'error', 'song_in_use');
  end if;
  delete from public.user_songs where id = s.id;
  return jsonb_build_object('ok', true, 'r2_key', s.r2_key);
end $$;

-- p_commit = false only checks and returns what the hub needs; true also writes the room's "current song" columns.
create or replace function public.song_room_play(p_user uuid, p_room_id uuid, p_song_id uuid, p_action text, p_commit boolean)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare v_room record; s public.user_songs;
begin
  if not private.flag_bool('room_songs_enabled', true) then return jsonb_build_object('ok', false, 'error', 'feature_off'); end if;
  if p_action not in ('play_now','enqueue','stop') then return jsonb_build_object('ok', false, 'error', 'bad_action'); end if;
  select host_id, ended_at into v_room from public.voice_rooms where id = p_room_id;
  if not found or v_room.ended_at is not null then return jsonb_build_object('ok', false, 'error', 'room_ended'); end if;
  if v_room.host_id <> p_user and not private.is_staff_uid(p_user) then return jsonb_build_object('ok', false, 'error', 'not_allowed'); end if;
  if v_room.host_id <> p_user and not exists (select 1 from public.room_participants where room_id = p_room_id and user_id = p_user and left_at is null) then
    return jsonb_build_object('ok', false, 'error', 'not_in_room');
  end if;
  if p_action = 'stop' then
    if p_commit then
      update public.voice_rooms set song_url = null, song_title = null, song_duration_ms = null, song_state = 'stopped',
             song_position_ms = 0, song_started_at = null, song_uploaded_by = null where id = p_room_id;
    end if;
    return jsonb_build_object('ok', true, 'payload', jsonb_build_object('room_id', p_room_id, 'action', 'stop', 'started_by', p_user));
  end if;
  select * into s from public.user_songs where id = p_song_id and user_id = p_user and status = 'ready';
  if not found then return jsonb_build_object('ok', false, 'error', 'song_not_found'); end if;
  if p_commit and p_action = 'play_now' then
    update public.voice_rooms set song_url = s.public_url, song_title = s.title, song_duration_ms = s.duration_ms, song_state = 'playing',
           song_position_ms = 0, song_started_at = now(), song_uploaded_by = p_user where id = p_room_id;
  end if;
  return jsonb_build_object('ok', true, 'payload', jsonb_build_object('room_id', p_room_id, 'song_url', s.public_url, 'title', s.title,
         'duration_ms', s.duration_ms, 'started_by', p_user, 'action', p_action));
end $$;

revoke all on function public.song_reserve(uuid, text, text, bigint, bigint), public.song_get(uuid, uuid), public.song_confirm(uuid, uuid, text),
  public.song_list(uuid), public.song_delete(uuid, uuid), public.song_room_play(uuid, uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.song_reserve(uuid, text, text, bigint, bigint), public.song_get(uuid, uuid), public.song_confirm(uuid, uuid, text),
  public.song_list(uuid), public.song_delete(uuid, uuid), public.song_room_play(uuid, uuid, uuid, text, boolean) to service_role;
