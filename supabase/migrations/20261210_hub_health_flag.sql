-- Hub health auto-toggle. Does nothing until app_flags.hub_health_auto = true.
insert into public.app_flags (key, value, description) values
  ('hub_health_auto', 'false'::jsonb, 'true = the hub-health-webhook may switch games_hub_enabled on/off when the monitor reports the Altare hub up/down. Keep false until the Android Games/Stories tabs ship.')
on conflict (key) do nothing;

create or replace function public.set_hub_enabled_from_health(p_enabled boolean)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog','public' as $$
declare v_auto jsonb; v_before jsonb; v_rows int;
begin
  select value into v_auto from public.app_flags where key = 'hub_health_auto';
  if v_auto is distinct from 'true'::jsonb then
    return jsonb_build_object('changed', false, 'reason', 'auto_off');
  end if;
  select value into v_before from public.app_flags where key = 'games_hub_enabled';
  update public.app_flags set value = to_jsonb(p_enabled), updated_at = now()
   where key = 'games_hub_enabled' and value is distinct from to_jsonb(p_enabled);
  get diagnostics v_rows = row_count;
  return jsonb_build_object('changed', v_rows > 0, 'enabled', p_enabled, 'before', v_before);
end $$;
revoke all on function public.set_hub_enabled_from_health(boolean) from public, anon, authenticated;
grant execute on function public.set_hub_enabled_from_health(boolean) to service_role;
