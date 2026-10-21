-- Transaction-only fixtures; run after the tracking migration. No real data persists.
begin;
select set_config('lms.qa_uid',gen_random_uuid()::text,true);
select set_config('lms.qa_session',gen_random_uuid()::text,true);
select set_config('lms.qa_asset','RTLS-QA-'||substr(current_setting('lms.qa_uid'),1,8),true);
insert into auth.users(id,email) values(current_setting('lms.qa_uid')::uuid,'rtls-qa-'||current_setting('lms.qa_uid')||'@example.invalid');
insert into auth.sessions(id,user_id) values(current_setting('lms.qa_session')::uuid,current_setting('lms.qa_uid')::uuid);
insert into private.lms_user_roles(user_id) values(current_setting('lms.qa_uid')::uuid);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('lms.qa_uid'),'role','authenticated','session_id',current_setting('lms.qa_session'))::text,true);
set local role authenticated;
select public.lms_save_asset(jsonb_build_object('id',current_setting('lms.qa_asset'),'name','RTLS fixture','model','QA','manufacturer','QA','serial',current_setting('lms.qa_asset'),'room','V313','purchasedOn','2026-01-01','lastCalibratedOn','2026-01-01','status','Available','condition','Serviceable / Good','remarks','Rollback fixture'),'remove',null);
select set_config('lms.qa_terminal',public.lms_open_terminal()->>'token',true);
select public.lms_tracking('layout','{"room":"V313","layout":{"version":1,"room":"V313","example":true,"width":5,"height":5,"shelves":[{"id":"QA-A","label":"QA Shelf","x":0,"y":0,"width":2,"depth":1,"levels":3,"slots":3}]}}');
select public.lms_tracking('tag',jsonb_build_object('room','V313','tagId',current_setting('lms.qa_asset'),'assetId',current_setting('lms.qa_asset'),'shelfId','QA-A','level',2,'slot',1));
select set_config('lms.qa_gateway',public.lms_tracking('gateway','{"room":"V313","gatewayId":"rollback-qa-gateway"}')->>'token',true);
reset role;
select set_config('request.jwt.claims','{"role":"anon"}',true);
set local role anon;
do $$ declare packet jsonb; sleep_event jsonb; result jsonb; tag jsonb; begin
  -- A battery report may arrive before this tag ever has a valid position.
  sleep_event:=jsonb_build_object('version',1,'kind','telemetry','eventId',gen_random_uuid(),'gatewayId','rollback-qa-gateway','tagId',current_setting('lms.qa_asset'),'room','V313','observedAt',now()-interval '12 seconds','activityState','asleep','battery',jsonb_build_object('rawWord',0));
  perform public.lms_tracking('ingest',sleep_event,null,current_setting('lms.qa_gateway'));
  result:=public.lms_tracking('snapshot','{"room":"V313"}',current_setting('lms.qa_terminal'));
  select e into tag from jsonb_array_elements(result->'positions') e where e->>'tagId'=current_setting('lms.qa_asset');
  if tag->>'x' is not null or tag->>'positionObservedAt' is not null or tag->>'activityState'<>'asleep' then raise exception 'QA: telemetry invented an initial position'; end if;
  packet:=jsonb_build_object('version',1,'eventId',gen_random_uuid(),'gatewayId','rollback-qa-gateway','tagId',current_setting('lms.qa_asset'),'room','V313','x',1,'y',0.5,'observedAt',now()-interval '10 seconds','quality','good','anchorCount',4,'estimatorState','EKF','activityState','awake','battery',jsonb_build_object('voltageMv',3000,'lowBattery',false,'alarm',false,'chargeCycles',0,'rawWord',4294967295::bigint));
  perform public.lms_tracking('ingest',packet,null,current_setting('lms.qa_gateway'));
  sleep_event:=jsonb_build_object('version',1,'kind','telemetry','eventId',gen_random_uuid(),'gatewayId','rollback-qa-gateway','tagId',current_setting('lms.qa_asset'),'room','V313','observedAt',now()-interval '4 seconds','activityState','asleep');
  perform public.lms_tracking('ingest',sleep_event,null,current_setting('lms.qa_gateway'));
  result:=public.lms_tracking('snapshot','{"room":"V313"}',current_setting('lms.qa_terminal'));
  select e into tag from jsonb_array_elements(result->'positions') e where e->>'tagId'=current_setting('lms.qa_asset');
  if tag->>'activityState'<>'asleep' or (tag->>'x')::float8<>1 or (tag->>'y')::float8<>0.5 or (tag->>'positionObservedAt')::timestamptz<>(packet->>'observedAt')::timestamptz or tag->'battery'<>packet->'battery' then raise exception 'QA: sleep changed fix or erased battery'; end if;
  result:=public.lms_tracking('ingest',sleep_event,null,current_setting('lms.qa_gateway'));
  if result->>'duplicate'<>'true' then raise exception 'QA: telemetry retry not deduplicated'; end if;
  begin perform public.lms_tracking('ingest',sleep_event||'{"activityState":"awake"}',null,current_setting('lms.qa_gateway')); raise exception 'QA: changed activity reused event'; exception when sqlstate '22023' then null; end;
  begin perform public.lms_tracking('ingest',sleep_event||'{"battery":{"voltageMv":-1}}',null,current_setting('lms.qa_gateway')); raise exception 'QA: invalid battery accepted'; exception when sqlstate '22023' then null; end;
  -- This fix arrives after sleep, but predates it. It is still newer than the previous fix.
  perform public.lms_tracking('ingest',packet||jsonb_build_object('eventId',gen_random_uuid(),'observedAt',now()-interval '8 seconds','x',1.5,'battery',null),null,current_setting('lms.qa_gateway'));
  -- A newer battery-only event must not wake the tag or move it.
  sleep_event:=sleep_event||jsonb_build_object('eventId',gen_random_uuid(),'observedAt',now()-interval '2 seconds','battery',jsonb_build_object('voltageMv',2380,'lowBattery',true,'alarm',true));
  sleep_event:=sleep_event-'activityState';
  perform public.lms_tracking('ingest',sleep_event,null,current_setting('lms.qa_gateway'));
  begin perform public.lms_tracking('ingest',sleep_event||'{"battery":{"voltageMv":2390}}',null,current_setting('lms.qa_gateway')); raise exception 'QA: changed battery reused event'; exception when sqlstate '22023' then null; end;
  -- Older battery readings cannot roll the battery state backward.
  perform public.lms_tracking('ingest',sleep_event||jsonb_build_object('eventId',gen_random_uuid(),'observedAt',now()-interval '6 seconds','battery',jsonb_build_object('voltageMv',2900)),null,current_setting('lms.qa_gateway'));
  result:=public.lms_tracking('snapshot','{"room":"V313"}',current_setting('lms.qa_terminal'));
  select e into tag from jsonb_array_elements(result->'positions') e where e->>'tagId'=current_setting('lms.qa_asset');
  if tag->>'activityState'<>'asleep' or (tag->>'x')::float8<>1.5 or (tag->'battery'->>'voltageMv')::integer<>2380 or not (tag->'battery'->>'lowBattery')::boolean then raise exception 'QA: independent telemetry ordering failed'; end if;
  -- A new blink wakes it, and a legacy position packet remains compatible.
  perform public.lms_tracking('ingest',(packet-'activityState'-'battery')||jsonb_build_object('eventId',gen_random_uuid(),'observedAt',now()),null,current_setting('lms.qa_gateway'));
  result:=public.lms_tracking('snapshot','{"room":"V313"}',current_setting('lms.qa_terminal'));
  select e into tag from jsonb_array_elements(result->'positions') e where e->>'tagId'=current_setting('lms.qa_asset');
  if tag->>'activityState'<>'unknown' or (tag->'battery'->>'voltageMv')::integer<>2380 then raise exception 'QA: legacy compatibility failed'; end if;
end; $$;
reset role;
do $$ begin
  if exists(select 1 from public.lms_movement_events where tag_id=current_setting('lms.qa_asset')) then raise exception 'QA: telemetry invented shelf transitions'; end if;
end; $$;
rollback;
