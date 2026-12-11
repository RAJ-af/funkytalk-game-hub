alter table public.room_game_types drop constraint if exists room_game_types_mode_check;
alter table public.room_game_types add constraint room_game_types_mode_check check (mode = any (array['score','turn','quiz','draw','hub']));
alter table public.room_game_types drop constraint if exists room_game_types_grading_check;
alter table public.room_game_types add constraint room_game_types_grading_check check (grading = any (array['client','server','hub']));
-- Hub board games for the voice room "Party Games" sheet. OFF until the Android client supports mode = 'hub'.
-- Turn on: update room_game_types set enabled = true where mode = 'hub';
insert into public.room_game_types (key, title, tier, duration_seconds, max_score, enabled, sort_order, mode, grading)
select v.* from (values
  ('hub_ludo','Ludo','free',20,1,false,51,'hub','hub'), ('hub_carrom','Carrom','free',25,1,false,52,'hub','hub'),
  ('hub_snakes','Snakes & Ladders','free',12,1,false,53,'hub','hub'), ('hub_xo','Tic-Tac-Toe','free',15,1,false,54,'hub','hub')
) as v(key,title,tier,duration_seconds,max_score,enabled,sort_order,mode,grading)
where not exists (select 1 from public.room_game_types t where t.key = v.key);
