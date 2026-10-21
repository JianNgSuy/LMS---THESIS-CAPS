-- Additive RTLS extension. Simulation is browser-only and never calls ingestion.
create table public.lms_room_layouts (room text primary key references public.lms_rooms(code), layout jsonb not null, updated_at timestamptz not null default now());
create table public.lms_tags (
  tag_id text primary key check (tag_id ~ '^[A-Za-z0-9_.:-]{1,64}$' and tag_id not like 'SIM-%'),
  asset_id text not null unique references public.lms_assets(id), room text not null references public.lms_rooms(code),
  shelf_id text, level integer check (level between 1 and 12), slot integer check (slot between 1 and 12),
  check ((shelf_id is null and level is null and slot is null) or (shelf_id is not null and level is not null and slot is not null))
);
create index lms_tags_room_idx on public.lms_tags(room);
create table private.lms_gateways (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,64}$'), room text not null references public.lms_rooms(code),
  token_hash bytea not null, created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), revoked_at timestamptz, last_seen_at timestamptz
);
create table public.lms_position_samples (
  event_id uuid primary key, gateway_id text not null references private.lms_gateways(id), tag_id text not null references public.lms_tags(tag_id),
  room text not null references public.lms_rooms(code), x double precision, y double precision,
  observed_at timestamptz not null, received_at timestamptz not null default clock_timestamp(),
  quality text not null check (quality in ('good','degraded','invalid')), anchor_count integer not null check (anchor_count between 0 and 32),
  estimator_state text not null check (length(estimator_state) between 1 and 100),
  check ((quality = 'invalid' and x is null and y is null) or (quality <> 'invalid' and x between -100000 and 100000 and y between -100000 and 100000 and x is not null and y is not null))
);
create index lms_positions_tag_time_idx on public.lms_position_samples(tag_id, observed_at desc);
create index lms_positions_gateway_idx on public.lms_position_samples(gateway_id);
create index lms_positions_room_time_idx on public.lms_position_samples(room, observed_at desc);
create table public.lms_position_latest (like public.lms_position_samples including defaults including constraints);
alter table public.lms_position_latest add primary key (tag_id);
alter table public.lms_position_latest add foreign key (tag_id) references public.lms_tags(tag_id);
create index lms_latest_room_idx on public.lms_position_latest(room);
create table public.lms_movement_events (
  event_id uuid primary key references public.lms_position_samples(event_id), tag_id text not null references public.lms_tags(tag_id),
  room text not null references public.lms_rooms(code), from_shelf text, to_shelf text, observed_at timestamptz not null
);
create index lms_movement_tag_time_idx on public.lms_movement_events(tag_id, observed_at desc);

alter table public.lms_room_layouts enable row level security;
alter table public.lms_tags enable row level security;
alter table private.lms_gateways enable row level security;
alter table public.lms_position_samples enable row level security;
alter table public.lms_position_latest enable row level security;
alter table public.lms_movement_events enable row level security;
revoke all on public.lms_room_layouts, public.lms_tags, public.lms_position_samples, public.lms_position_latest, public.lms_movement_events, private.lms_gateways from public, anon, authenticated;
grant select on public.lms_position_latest to authenticated;
create policy lms_latest_technician on public.lms_position_latest for select to authenticated using ((select private.lms_is_technician()));

create function private.lms_tracking_shelf(p_room text, p_x double precision, p_y double precision)
returns text language sql stable security definer set search_path = '' as $$
  select s->>'id' from public.lms_room_layouts l, jsonb_array_elements(l.layout->'shelves') s
  where l.room=p_room and p_x >= (s->>'x')::float8 and p_x <= (s->>'x')::float8+(s->>'width')::float8
    and p_y >= (s->>'y')::float8 and p_y <= (s->>'y')::float8+(s->>'depth')::float8 limit 1;
$$;

-- Authorization is checked before every operation. The raw gateway credential is
-- only returned once at creation/rotation; only its SHA-256 digest is stored.
create function private.lms_tracking(p_action text, p_payload jsonb, p_terminal_token text, p_gateway_token text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare room_code text; v_layout jsonb; s jsonb; bound_tag public.lms_tags; g private.lms_gateways; p public.lms_position_samples;
  old_p public.lms_position_latest; raw_token text; old_shelf text; new_shelf text; v_id text; v_asset public.lms_assets; did_insert boolean;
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
    select * into old_p from public.lms_position_latest where tag_id=bound_tag.tag_id for update;
    insert into public.lms_position_samples(event_id,gateway_id,tag_id,room,x,y,observed_at,quality,anchor_count,estimator_state)
    values ((p_payload->>'eventId')::uuid,g.id,bound_tag.tag_id,g.room,(p_payload->>'x')::float8,(p_payload->>'y')::float8,
      (p_payload->>'observedAt')::timestamptz,p_payload->>'quality',(p_payload->>'anchorCount')::integer,p_payload->>'estimatorState')
    on conflict (event_id) do nothing returning * into p;
    did_insert := found;
    if not did_insert then
      if not exists (select 1 from public.lms_position_samples e where e.event_id=(p_payload->>'eventId')::uuid and e.gateway_id=g.id and e.tag_id=bound_tag.tag_id and e.room=g.room and e.x is not distinct from (p_payload->>'x')::float8 and e.y is not distinct from (p_payload->>'y')::float8 and e.observed_at=(p_payload->>'observedAt')::timestamptz and e.quality=p_payload->>'quality' and e.anchor_count=(p_payload->>'anchorCount')::integer and e.estimator_state=p_payload->>'estimatorState') then
        raise exception using errcode='22023',message='An event ID cannot be reused for a different sample.';
      end if;
      return jsonb_build_object('accepted',true,'duplicate',true);
    end if;
    if p.observed_at > clock_timestamp()+interval '5 minutes' then raise exception using errcode='22023',message='The gateway timestamp is too far in the future.'; end if;
    if old_p.tag_id is null or (p.observed_at,p.event_id) > (old_p.observed_at,old_p.event_id) then
      insert into public.lms_position_latest select p.* on conflict(tag_id) do update set event_id=excluded.event_id,gateway_id=excluded.gateway_id,room=excluded.room,x=excluded.x,y=excluded.y,observed_at=excluded.observed_at,received_at=excluded.received_at,quality=excluded.quality,anchor_count=excluded.anchor_count,estimator_state=excluded.estimator_state;
      -- Invalid fixes cannot establish a zone transition. Shelf identification is horizontal only.
      if p.quality <> 'invalid' and old_p.tag_id is not null and old_p.quality <> 'invalid' then
        old_shelf := private.lms_tracking_shelf(old_p.room,old_p.x,old_p.y); new_shelf := private.lms_tracking_shelf(p.room,p.x,p.y);
        if old_shelf is distinct from new_shelf then insert into public.lms_movement_events values(p.event_id,bound_tag.tag_id,g.room,old_shelf,new_shelf,p.observed_at); end if;
      end if;
    end if;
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
      'positions',coalesce((select jsonb_agg(jsonb_build_object('eventId',a.event_id,'tagId',a.tag_id,'room',a.room,'x',a.x,'y',a.y,'observedAt',a.observed_at,'receivedAt',a.received_at,'quality',a.quality,'anchorCount',a.anchor_count,'estimatorState',a.estimator_state) order by a.tag_id) from public.lms_position_latest a join public.lms_tags t on t.tag_id=a.tag_id join public.lms_assets b on b.id=t.asset_id where a.room=room_code and t.room=room_code and b.room=room_code and b.deleted_at is null),'[]'::jsonb));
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
revoke all on function private.lms_tracking_shelf(text,float8,float8), private.lms_tracking(text,jsonb,text,text) from public,anon,authenticated;
grant execute on function private.lms_tracking(text,jsonb,text,text) to anon,authenticated;
create function public.lms_tracking(p_action text,p_payload jsonb,p_terminal_token text default null,p_gateway_token text default null)
returns jsonb language sql volatile security invoker set search_path='' as $$ select private.lms_tracking(p_action,p_payload,p_terminal_token,p_gateway_token); $$;
revoke all on function public.lms_tracking(text,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.lms_tracking(text,jsonb,text,text) to anon,authenticated;
-- Explicitly illustrative geometry for both approved rooms, never measured locations.
insert into public.lms_room_layouts(room,layout)
select code,jsonb_build_object('version',1,'room',code,'width',5,'height',5,'example',true,'shelves',
  '[{"id":"S-A","label":"Shelf A","x":0.35,"y":3.85,"width":1.85,"depth":0.65,"levels":3,"slots":3},{"id":"S-B","label":"Shelf B","x":2.8,"y":3.85,"width":1.85,"depth":0.65,"levels":3,"slots":3},{"id":"S-C","label":"Shelf C","x":0.35,"y":0.7,"width":0.65,"depth":2.3,"levels":3,"slots":3}]'::jsonb)
from public.lms_rooms where code in ('V313','V302A');
alter publication supabase_realtime add table public.lms_position_latest;
notify pgrst,'reload schema';
