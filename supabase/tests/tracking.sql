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
do $$ begin
  begin perform public.lms_tracking('layout','{"room":"V313","layout":{"version":1,"room":"V313","example":true,"width":5,"height":5,"shelves":[]}}'); raise exception 'QA: removed assigned shelf'; exception when sqlstate '22023' then null; end;
  begin perform public.lms_tracking('layout','{"room":"V313","layout":{"version":1,"room":"V313","example":true,"shelves":[]}}'); raise exception 'QA: accepted incomplete layout'; exception when sqlstate '22023' then null; end;
  begin update public.lms_position_latest set x=1; raise exception 'QA: direct write granted'; exception when insufficient_privilege then null; end;
end; $$;
reset role;
select set_config('request.jwt.claims','{"role":"anon"}',true);
set local role anon;
do $$ declare packet jsonb; result jsonb; begin
  begin perform public.lms_tracking('snapshot','{"room":"V313"}'); raise exception 'QA: unlocked data without terminal'; exception when sqlstate '28000' then null; end;
  begin perform count(*) from public.lms_position_latest; raise exception 'QA: anonymous position access'; exception when insufficient_privilege then null; end;
  begin perform public.lms_tracking('gateway','{"room":"V313","gatewayId":"bad"}'); raise exception 'QA: student provisioned gateway'; exception when insufficient_privilege then null; end;
  packet:=jsonb_build_object('version',1,'eventId',gen_random_uuid(),'gatewayId','rollback-qa-gateway','tagId',current_setting('lms.qa_asset'),'room','V313','x',1,'y',0.5,'observedAt',now()-interval '5 seconds','quality','good','anchorCount',4,'estimatorState','EKF');
  begin perform public.lms_tracking('ingest',packet,null,repeat('0',64)); raise exception 'QA: unauthenticated gateway accepted'; exception when insufficient_privilege then null; end;
  result:=public.lms_tracking('ingest',packet,null,current_setting('lms.qa_gateway'));
  if result->>'duplicate'<>'false' then raise exception 'QA: first sample failed'; end if;
  result:=public.lms_tracking('ingest',packet,null,current_setting('lms.qa_gateway'));
  if result->>'duplicate'<>'true' then raise exception 'QA: retransmission not deduplicated'; end if;
  begin perform public.lms_tracking('ingest',packet||'{"x":2}',null,current_setting('lms.qa_gateway')); raise exception 'QA: reused event with changed data'; exception when sqlstate '22023' then null; end;
  begin perform public.lms_tracking('ingest',packet||'{"room":"V302A"}',null,current_setting('lms.qa_gateway')); raise exception 'QA: gateway crossed rooms'; exception when sqlstate '22023' then null; end;
  perform public.lms_tracking('ingest',packet||jsonb_build_object('eventId',gen_random_uuid(),'x',3,'observedAt',now()),null,current_setting('lms.qa_gateway'));
  perform public.lms_tracking('ingest',packet||jsonb_build_object('eventId',gen_random_uuid(),'x',4,'observedAt',now()-interval '10 seconds'),null,current_setting('lms.qa_gateway'));
  result:=public.lms_tracking('snapshot','{"room":"V313"}',current_setting('lms.qa_terminal'));
  if not exists(select 1 from jsonb_array_elements(result->'positions') e where e->>'tagId'=current_setting('lms.qa_asset') and (e->>'x')::float8=3) then raise exception 'QA: old packet replaced latest'; end if;
  if result::text like '%token_hash%' or result::text like '%studentId%' then raise exception 'QA: private data leaked in snapshot'; end if;
  if not exists(select 1 from jsonb_array_elements(result->'tags') e where e->>'tagId'=current_setting('lms.qa_asset') and (e->>'level')::integer=2) then raise exception 'QA: assignment missing'; end if;
end; $$;
reset role;
do $$ begin
  if (select count(*) from public.lms_position_samples where tag_id=current_setting('lms.qa_asset'))<>3 then raise exception 'QA: incorrect retained sample count'; end if;
  if (select count(*) from public.lms_movement_events where tag_id=current_setting('lms.qa_asset'))<>1 then raise exception 'QA: shelf transition missing'; end if;
end; $$;
rollback;
