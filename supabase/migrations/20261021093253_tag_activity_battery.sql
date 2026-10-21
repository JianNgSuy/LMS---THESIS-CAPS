-- Additive wake-on-motion and battery telemetry. Keep original history intact.
-- No silence timeout is interpreted as sleep. Gateway/bridge reports sleep explicitly.
create function private.lms_valid_battery(b jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare k text; v jsonb;
begin
  if b is null or b='null'::jsonb then return true; end if;
  if jsonb_typeof(b)<>'object' or b='{}'::jsonb then return false; end if;
  for k,v in select * from jsonb_each(b) loop
    if k in ('voltageMv','chargeCycles','rawWord') then
      if jsonb_typeof(v)<>'number' then return false; end if;
      if (v::text)::numeric<0 or (v::text)::numeric>(case when k='voltageMv' then 5000 else 4294967295 end) or trunc((v::text)::numeric)<>(v::text)::numeric then return false; end if;
    elsif k in ('lowBattery','alarm') then
      if jsonb_typeof(v)<>'boolean' then return false; end if;
    else return false;
    end if;
  end loop;
  return true;
end; $$;
revoke all on function private.lms_valid_battery(jsonb) from public,anon,authenticated;
alter table public.lms_position_samples
  add column event_kind text not null default 'position' check (event_kind in ('position','telemetry')),
  add column position_observed_at timestamptz,
  add column position_event_id uuid,
  add column activity_state text check (activity_state in ('awake','asleep','unknown')),
  add column activity_observed_at timestamptz,
  add column activity_event_id uuid,
  add column battery jsonb,
  add column battery_observed_at timestamptz,
  add column battery_event_id uuid;
alter table public.lms_position_latest
  add column event_kind text not null default 'position' check (event_kind in ('position','telemetry')),
  add column position_observed_at timestamptz,
  add column position_event_id uuid,
  add column activity_state text check (activity_state in ('awake','asleep','unknown')),
  add column activity_observed_at timestamptz,
  add column activity_event_id uuid,
  add column battery jsonb,
  add column battery_observed_at timestamptz,
  add column battery_event_id uuid;

create or replace function private.lms_tracking(p_action text, p_payload jsonb, p_terminal_token text, p_gateway_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare room_code text; v_layout jsonb; s jsonb; bound_tag public.lms_tags; g private.lms_gateways; p public.lms_position_samples;
  old_p public.lms_position_latest; raw_token text; old_shelf text; new_shelf text; v_id text; v_asset public.lms_assets; did_insert boolean; incoming_kind text; position_changed boolean;
begin
  if p_action = 'ingest' then
    v_id := p_payload->>'gatewayId';
    if p_gateway_token is null or p_gateway_token !~ '^[0-9a-f]{64}$' then raise exception using errcode='42501',message='Invalid gateway credentials.'; end if;
    select * into g from private.lms_gateways where id=v_id and revoked_at is null and token_hash=extensions.digest(p_gateway_token,'sha256') for update;
    if not found then raise exception using errcode='42501',message='Invalid gateway credentials.'; end if;
    if p_payload->>'version' is distinct from '1' or p_payload->>'room' is distinct from g.room then raise exception using errcode='22023',message='Unsupported packet version or gateway room.'; end if;
    select * into bound_tag from public.lms_tags where tag_id=p_payload->>'tagId' and room=g.room for update;
    if not found then raise exception using errcode='22023',message='Register this tag in the gateway room first.'; end if;
    if not exists (select 1 from public.lms_assets where id=bound_tag.asset_id and deleted_at is null and room=g.room) then raise exception using errcode='22023',message='The mapped equipment is inactive or belongs to another room.'; end if;
    incoming_kind := coalesce(p_payload->>'kind','position');
    if incoming_kind not in ('position','telemetry') or (p_payload->>'activityState' is not null and p_payload->>'activityState' not in ('awake','asleep','unknown')) or not private.lms_valid_battery(p_payload->'battery') then
      raise exception using errcode='22023',message='Invalid activity or battery telemetry.';
    end if;
    if incoming_kind='telemetry' then
      if p_payload->>'activityState' is null and (p_payload->'battery' is null or p_payload->'battery'='null'::jsonb) then raise exception using errcode='22023',message='Telemetry needs activity or battery data.'; end if;
      p_payload := p_payload || '{"x":null,"y":null,"quality":"invalid","anchorCount":0,"estimatorState":"telemetry_only"}'::jsonb;
    end if;
    select * into old_p from public.lms_position_latest where tag_id=bound_tag.tag_id for update;
    insert into public.lms_position_samples(event_id,gateway_id,tag_id,room,x,y,observed_at,quality,anchor_count,estimator_state,event_kind,activity_state,battery)
    values ((p_payload->>'eventId')::uuid,g.id,bound_tag.tag_id,g.room,(p_payload->>'x')::float8,(p_payload->>'y')::float8,
      (p_payload->>'observedAt')::timestamptz,p_payload->>'quality',(p_payload->>'anchorCount')::integer,p_payload->>'estimatorState',incoming_kind,p_payload->>'activityState',nullif(p_payload->'battery','null'::jsonb))
    on conflict (event_id) do nothing returning * into p;
    did_insert := found;
    if not did_insert then
      if not exists (select 1 from public.lms_position_samples e where e.event_id=(p_payload->>'eventId')::uuid and e.gateway_id=g.id and e.tag_id=bound_tag.tag_id and e.room=g.room and e.x is not distinct from (p_payload->>'x')::float8 and e.y is not distinct from (p_payload->>'y')::float8 and e.observed_at=(p_payload->>'observedAt')::timestamptz and e.quality=p_payload->>'quality' and e.anchor_count=(p_payload->>'anchorCount')::integer and e.estimator_state=p_payload->>'estimatorState' and e.event_kind=incoming_kind and e.activity_state is not distinct from p_payload->>'activityState' and e.battery is not distinct from nullif(p_payload->'battery','null'::jsonb)) then
        raise exception using errcode='22023',message='An event ID cannot be reused for a different sample.';
      end if;
      return jsonb_build_object('accepted',true,'duplicate',true);
    end if;
    if p.observed_at > clock_timestamp()+interval '5 minutes' then raise exception using errcode='22023',message='The gateway timestamp is too far in the future.'; end if;
    -- Each channel is ordered independently. A delayed fix may still be the newest
    -- position even when a newer battery-only event has already arrived.
    position_changed := incoming_kind='position' and (old_p.tag_id is null or
      (p.observed_at,p.event_id) > (coalesce(old_p.position_observed_at,old_p.observed_at),coalesce(old_p.position_event_id,old_p.event_id)) or old_p.position_observed_at is null and old_p.event_kind='telemetry');
    if position_changed then
      p.position_observed_at:=p.observed_at; p.position_event_id:=p.event_id;
      if p.quality <> 'invalid' and old_p.tag_id is not null and old_p.quality <> 'invalid' then
        old_shelf:=private.lms_tracking_shelf(old_p.room,old_p.x,old_p.y); new_shelf:=private.lms_tracking_shelf(p.room,p.x,p.y);
        if old_shelf is distinct from new_shelf then insert into public.lms_movement_events values(p.event_id,bound_tag.tag_id,g.room,old_shelf,new_shelf,p.observed_at); end if;
      end if;
    else
      p.x:=old_p.x; p.y:=old_p.y; p.quality:=coalesce(old_p.quality,'invalid'); p.anchor_count:=coalesce(old_p.anchor_count,0); p.estimator_state:=coalesce(old_p.estimator_state,'telemetry_only');
      p.position_observed_at:=coalesce(old_p.position_observed_at,case when old_p.event_kind='position' then old_p.observed_at end); p.position_event_id:=coalesce(old_p.position_event_id,case when old_p.event_kind='position' then old_p.event_id end);
    end if;
    if (p.activity_state is not null or incoming_kind='position') and (old_p.activity_observed_at is null or (p.observed_at,p.event_id)>(old_p.activity_observed_at,old_p.activity_event_id)) then
      p.activity_state:=coalesce(p.activity_state,'unknown'); p.activity_observed_at:=p.observed_at; p.activity_event_id:=p.event_id;
    else
      p.activity_state:=old_p.activity_state; p.activity_observed_at:=old_p.activity_observed_at; p.activity_event_id:=old_p.activity_event_id;
    end if;
    if p.battery is not null and (old_p.battery_observed_at is null or (p.observed_at,p.event_id)>(old_p.battery_observed_at,old_p.battery_event_id)) then
      p.battery_observed_at:=p.observed_at; p.battery_event_id:=p.event_id;
    else
      p.battery:=old_p.battery; p.battery_observed_at:=old_p.battery_observed_at; p.battery_event_id:=old_p.battery_event_id;
    end if;
    if old_p.tag_id is not null and (p.observed_at,p.event_id)<(old_p.observed_at,old_p.event_id) then
      p.event_id:=old_p.event_id; p.gateway_id:=old_p.gateway_id; p.observed_at:=old_p.observed_at; p.received_at:=old_p.received_at; p.event_kind:=old_p.event_kind;
    end if;
    insert into public.lms_position_latest select p.* on conflict(tag_id) do update set
      event_id=excluded.event_id,gateway_id=excluded.gateway_id,room=excluded.room,x=excluded.x,y=excluded.y,observed_at=excluded.observed_at,received_at=excluded.received_at,quality=excluded.quality,anchor_count=excluded.anchor_count,estimator_state=excluded.estimator_state,
      event_kind=excluded.event_kind,position_observed_at=excluded.position_observed_at,position_event_id=excluded.position_event_id,activity_state=excluded.activity_state,activity_observed_at=excluded.activity_observed_at,activity_event_id=excluded.activity_event_id,battery=excluded.battery,battery_observed_at=excluded.battery_observed_at,battery_event_id=excluded.battery_event_id;
    update private.lms_gateways set last_seen_at=clock_timestamp() where id=g.id;
    return jsonb_build_object('accepted',true,'duplicate',false);
  end if;
  if p_action='snapshot' then perform private.lms_assert_terminal(p_terminal_token);
  else perform private.lms_assert_technician(); end if;
  room_code := p_payload->>'room';
  if not exists(select 1 from public.lms_rooms where code=room_code) then raise exception using errcode='22023',message='Choose an approved laboratory.'; end if;
  if p_action in ('layout','tag') then perform 1 from public.lms_rooms where code=room_code for update; end if;
  if p_action='snapshot' then
    select layout into v_layout from public.lms_room_layouts where room=room_code;
    return jsonb_build_object('layout',v_layout,
      'tags',coalesce((select jsonb_agg(jsonb_build_object('tagId',a.tag_id,'assetId',a.asset_id,'room',a.room,'shelfId',a.shelf_id,'level',a.level,'slot',a.slot) order by a.tag_id) from public.lms_tags a join public.lms_assets b on b.id=a.asset_id where a.room=room_code and b.deleted_at is null and b.room=room_code),'[]'::jsonb),
      'positions',coalesce((select jsonb_agg(jsonb_build_object('eventId',a.event_id,'tagId',a.tag_id,'room',a.room,'x',a.x,'y',a.y,'observedAt',a.observed_at,'receivedAt',a.received_at,'quality',a.quality,'anchorCount',a.anchor_count,'estimatorState',a.estimator_state,'positionObservedAt',coalesce(a.position_observed_at,case when a.event_kind='position' then a.observed_at end),'activityState',coalesce(a.activity_state,'unknown'),'activityObservedAt',a.activity_observed_at,'battery',a.battery,'batteryObservedAt',a.battery_observed_at) order by a.tag_id) from public.lms_position_latest a join public.lms_tags t on t.tag_id=a.tag_id join public.lms_assets b on b.id=t.asset_id where a.room=room_code and t.room=room_code and b.room=room_code and b.deleted_at is null),'[]'::jsonb));
  elsif p_action='layout' then
    v_layout := p_payload->'layout';
    if not coalesce(v_layout ?& array['version','room','example','width','height','shelves'] and jsonb_typeof(v_layout->'width')='number' and jsonb_typeof(v_layout->'height')='number',false) then raise exception using errcode='22023',message='Complete numeric room dimensions are required.'; end if;
    if v_layout->>'version' is distinct from '1' or v_layout->>'room' is distinct from room_code or jsonb_typeof(v_layout->'example') is distinct from 'boolean' or jsonb_typeof(v_layout->'shelves') is distinct from 'array' or not ((v_layout->>'width')::numeric between 1 and 100) or not ((v_layout->>'height')::numeric between 1 and 100) or jsonb_array_length(v_layout->'shelves')>50 then raise exception using errcode='22023',message='Invalid room layout.'; end if;
    if (select count(*)<>count(distinct e->>'id') from jsonb_array_elements(v_layout->'shelves') e) then raise exception using errcode='22023',message='Shelf IDs must be unique.'; end if;
    for s in select * from jsonb_array_elements(v_layout->'shelves') loop
      if not coalesce(s ?& array['id','label','x','y','width','depth','levels','slots'] and jsonb_typeof(s->'id')='string' and jsonb_typeof(s->'label')='string' and jsonb_typeof(s->'x')='number' and jsonb_typeof(s->'y')='number' and jsonb_typeof(s->'width')='number' and jsonb_typeof(s->'depth')='number' and jsonb_typeof(s->'levels')='number' and jsonb_typeof(s->'slots')='number',false) then raise exception using errcode='22023',message='Complete numeric shelf dimensions are required.'; end if;
      if s->>'id' is null or s->>'id' !~ '^[A-Za-z0-9_-]{1,32}$' or s->>'label' is null or length(btrim(s->>'label')) not between 1 and 80 or not ((s->>'levels')::numeric between 1 and 12 and (s->>'levels')::numeric=trunc((s->>'levels')::numeric)) or not ((s->>'slots')::numeric between 1 and 12 and (s->>'slots')::numeric=trunc((s->>'slots')::numeric)) or not ((s->>'x')::numeric>=0 and (s->>'y')::numeric>=0 and (s->>'width')::numeric>0 and (s->>'depth')::numeric>0 and (s->>'x')::numeric+(s->>'width')::numeric <= (v_layout->>'width')::numeric and (s->>'y')::numeric+(s->>'depth')::numeric <= (v_layout->>'height')::numeric) then raise exception using errcode='22023',message='Invalid shelf dimensions or levels.'; end if;
    end loop;
    if exists(select 1 from jsonb_array_elements(v_layout->'shelves') a,jsonb_array_elements(v_layout->'shelves') b where a->>'id'<b->>'id' and (a->>'x')::numeric<(b->>'x')::numeric+(b->>'width')::numeric and (a->>'x')::numeric+(a->>'width')::numeric>(b->>'x')::numeric and (a->>'y')::numeric<(b->>'y')::numeric+(b->>'depth')::numeric and (a->>'y')::numeric+(a->>'depth')::numeric>(b->>'y')::numeric) then raise exception using errcode='22023',message='Shelf footprints cannot overlap.'; end if;
    if exists(select 1 from public.lms_tags t where t.room=room_code and t.shelf_id is not null and not exists(select 1 from jsonb_array_elements(v_layout->'shelves') e where e->>'id'=t.shelf_id and (e->>'levels')::integer>=t.level and (e->>'slots')::integer>=t.slot)) then raise exception using errcode='22023',message='Unassign affected shelf slots before removing or shrinking a shelf.'; end if;
    insert into public.lms_room_layouts values(room_code,v_layout,now()) on conflict(room) do update set layout=excluded.layout,updated_at=excluded.updated_at;
  elsif p_action='tag' then
    v_id := p_payload->>'tagId';
    select * into v_asset from public.lms_assets where id=p_payload->>'assetId' and room=room_code and deleted_at is null;
    if not found then raise exception using errcode='22023',message='Choose active equipment in this room.'; end if;
    if exists(select 1 from public.lms_tags where tag_id=v_id and (asset_id<>v_asset.id or room<>room_code)) then raise exception using errcode='22023',message='This tag is already linked to another asset or room.'; end if;
    if p_payload->>'shelfId' is not null then
      select e into s from public.lms_room_layouts l,jsonb_array_elements(l.layout->'shelves') e where l.room=room_code and e->>'id'=p_payload->>'shelfId';
      if s is null or not ((p_payload->>'level')::integer between 1 and (s->>'levels')::integer and (p_payload->>'slot')::integer between 1 and (s->>'slots')::integer) or p_payload->>'level' is null or p_payload->>'slot' is null then raise exception using errcode='22023',message='Choose a valid shelf level and slot.'; end if;
    end if;
    insert into public.lms_tags values(v_id,v_asset.id,room_code,p_payload->>'shelfId',case when p_payload->>'shelfId' is null then null else (p_payload->>'level')::integer end,case when p_payload->>'shelfId' is null then null else (p_payload->>'slot')::integer end)
      on conflict(tag_id) do update set shelf_id=excluded.shelf_id,level=excluded.level,slot=excluded.slot;
  elsif p_action='gateway' then
    v_id:=p_payload->>'gatewayId'; raw_token:=encode(extensions.gen_random_bytes(32),'hex');
    insert into private.lms_gateways(id,room,token_hash,created_by) values(v_id,room_code,extensions.digest(raw_token,'sha256'),auth.uid())
      on conflict(id) do update set room=excluded.room,token_hash=excluded.token_hash,revoked_at=null,created_by=excluded.created_by;
    return jsonb_build_object('gatewayId',v_id,'room',room_code,'token',raw_token);
  else raise exception using errcode='22023',message='Unknown tracking operation.';
  end if;
  return jsonb_build_object('ok',true);
end; $$;
notify pgrst,'reload schema';
