-- Rolled-back test for 20261222_room_songs.sql. Needs 3 auth users. Result is in the error text: TEST_RESULT: ALL PASSED (n checks)
create or replace function pg_temp.chk(c boolean, msg text) returns void language plpgsql as $$
begin if c is not true then raise exception 'TEST_RESULT: FAIL - %', msg; end if; end $$;

do $$
declare
  u1 uuid; u2 uuid; u3 uuid; v_room uuid; r jsonb; s1 uuid; s2 uuid; s3 uuid; n integer := 0; i integer;
begin
  select id into u1 from auth.users order by id limit 1 offset 0;
  select id into u2 from auth.users order by id limit 1 offset 1;
  select id into u3 from auth.users order by id limit 1 offset 2;
  if u3 is null then raise exception 'TEST_RESULT: SKIPPED (need 3 users)'; end if;

  -- reserve rules (free user)
  r := public.song_reserve(u1, E'My\x01 song', 'MP3', 4000000, 200000);
  perform pg_temp.chk((r->>'ok')::boolean and (r->>'r2_key') like 'songs/' || u1 || '/%.mp3', 'reserve ok'); s1 := (r->>'song_id')::uuid; n := n + 1;
  perform pg_temp.chk(public.song_reserve(u1, 'x', 'wav', 1000, 200000)->>'error' = 'bad_ext', 'wav refused'); n := n + 1;
  perform pg_temp.chk(public.song_reserve(u1, 'x', 'mp3', 15 * 1048576 + 1, 200000)->>'error' = 'bad_size', 'too big'); n := n + 1;
  perform pg_temp.chk(public.song_reserve(u1, 'x', 'mp3', 1000, 500)->>'error' = 'bad_duration', 'too short'); n := n + 1;
  r := public.song_reserve(u1, 'Two', 'm4a', 3000000, 180000); s2 := (r->>'song_id')::uuid;
  perform pg_temp.chk((r->>'ok')::boolean, 'second upload ok'); n := n + 1;
  perform pg_temp.chk(public.song_reserve(u1, 'Three', 'ogg', 3000000, 180000)->>'error' = 'daily_limit', 'third upload today blocked'); n := n + 1;

  -- confirm, list, delete (deleting does not give the daily upload back)
  perform pg_temp.chk((public.song_confirm(u1, s1, 'https://cdn.test/songs/a.mp3')->>'ok')::boolean, 'confirm 1'); n := n + 1;
  perform pg_temp.chk((public.song_confirm(u1, s2, 'https://cdn.test/songs/b.m4a')->>'ok')::boolean, 'confirm 2'); n := n + 1;
  perform pg_temp.chk((public.song_confirm(u1, s2, 'https://cdn.test/songs/b.m4a')->>'ok')::boolean, 'confirm is idempotent'); n := n + 1;
  perform pg_temp.chk(public.song_confirm(u2, s1, 'x')->>'error' = 'not_found', 'other user cannot confirm'); n := n + 1;
  r := public.song_list(u1);
  perform pg_temp.chk(jsonb_array_length(r->'songs') = 2 and (r->'limits'->>'daily_used')::int = 2 and (r->'limits'->>'library_max')::int = 5, 'list + limits'); n := n + 1;
  perform pg_temp.chk(r->'songs'->0->>'title' in ('Two', 'My  song', 'My song'), 'title cleaned'); n := n + 1;
  perform pg_temp.chk((public.song_delete(u1, s2)->>'r2_key') like 'songs/%', 'delete returns key'); n := n + 1;
  perform pg_temp.chk(public.song_delete(u2, s1)->>'error' = 'not_found', 'other user cannot delete'); n := n + 1;
  perform pg_temp.chk(public.song_reserve(u1, 'again', 'mp3', 1000, 200000)->>'error' = 'daily_limit', 'delete does not refund daily upload'); n := n + 1;

  -- library full (reset today's counter, fill to 5)
  delete from public.song_upload_counter where user_id = u1;
  for i in 1..4 loop
    insert into public.user_songs (user_id, title, r2_key, public_url, duration_ms, file_size_bytes, status)
    values (u1, 'f' || i, 'songs/' || u1 || '/f' || i || '.mp3', 'https://cdn.test/songs/f' || i || '.mp3', 100000, 1000, 'ready');
  end loop;
  perform pg_temp.chk(public.song_reserve(u1, 'sixth', 'mp3', 1000, 200000)->>'error' = 'library_full', 'sixth song blocked'); n := n + 1;

  -- VIP: bigger library, no daily limit
  create or replace function private.is_vip(p_user_id uuid) returns boolean language sql stable as $f$ select true $f$;
  perform pg_temp.chk((public.song_reserve(u1, 'vip 1', 'mp3', 1000, 200000)->>'ok')::boolean, 'vip can exceed 5'); n := n + 1;
  perform pg_temp.chk((public.song_reserve(u1, 'vip 2', 'mp3', 1000, 200000)->>'ok')::boolean and (public.song_reserve(u1, 'vip 3', 'mp3', 1000, 200000)->>'ok')::boolean, 'vip unlimited daily'); n := n + 1;
  create or replace function private.is_vip(p_user_id uuid) returns boolean language sql stable as $f$ select false $f$;

  -- room play rules
  insert into public.voice_rooms (host_id, title) values (u1, 'song test room') returning id into v_room;
  insert into public.room_participants (room_id, user_id, role) values (v_room, u2, 'listener'), (v_room, u3, 'listener');
  perform pg_temp.chk(public.song_room_play(u1, v_room, s1, 'play_now', false)->'payload'->>'song_url' = 'https://cdn.test/songs/a.mp3', 'check returns the payload'); n := n + 1;
  perform pg_temp.chk((select song_url is null from public.voice_rooms where id = v_room), 'check does not write'); n := n + 1;
  perform public.song_room_play(u1, v_room, s1, 'play_now', true);
  perform pg_temp.chk((select song_state = 'playing' and song_title like 'My%song' from public.voice_rooms where id = v_room), 'commit writes the room'); n := n + 1;
  perform pg_temp.chk(public.song_room_play(u2, v_room, s1, 'play_now', true)->>'error' = 'not_allowed', 'listener cannot play'); n := n + 1;
  perform pg_temp.chk(public.song_delete(u1, s1)->>'error' = 'song_in_use', 'cannot delete the song that is playing'); n := n + 1;
  insert into public.user_roles (user_id, role) values (u3::text, 'moderator') on conflict (user_id) do update set role = 'moderator';
  insert into public.user_songs (id, user_id, title, r2_key, public_url, duration_ms, file_size_bytes, status)
  values (gen_random_uuid(), u3, 'staff song', 'songs/' || u3 || '/s.mp3', 'https://cdn.test/songs/s.mp3', 100000, 1000, 'ready') returning id into s3;
  perform pg_temp.chk((public.song_room_play(u3, v_room, s3, 'enqueue', true)->>'ok')::boolean, 'staff can control the room'); n := n + 1;
  perform pg_temp.chk(public.song_room_play(u1, v_room, s3, 'play_now', true)->>'error' = 'song_not_found', 'only your own library'); n := n + 1;
  perform public.song_room_play(u1, v_room, null, 'stop', true);
  perform pg_temp.chk((select song_url is null and song_state = 'stopped' from public.voice_rooms where id = v_room), 'stop clears the room'); n := n + 1;
  update public.voice_rooms set ended_at = now() where id = v_room;
  perform pg_temp.chk(public.song_room_play(u1, v_room, s1, 'play_now', false)->>'error' = 'room_ended', 'ended room refused'); n := n + 1;

  -- the app roles cannot call these directly
  begin
    set local role authenticated;
    perform public.song_list(u1);
    reset role;
    raise exception 'TEST_RESULT: FAIL - authenticated could call song_list';
  exception when insufficient_privilege then reset role; n := n + 1;
  end;

  raise exception 'TEST_RESULT: ALL PASSED (% checks)', n;
end $$;
