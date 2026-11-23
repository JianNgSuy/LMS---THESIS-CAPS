-- Run after the migration as the database owner. Every fixture is rolled back.
-- No passwords, login credentials, or real student records are created.
begin;
select set_config('lms.test_uid', gen_random_uuid()::text, true);
select set_config('lms.test_session', gen_random_uuid()::text, true);
select set_config('lms.test_asset', 'SQL-QA-' || substr(current_setting('lms.test_uid'), 1, 8), true);
insert into auth.users(id, email) values (current_setting('lms.test_uid')::uuid, 'lms-sql-' || current_setting('lms.test_uid') || '@example.invalid');
insert into auth.sessions(id, user_id) values (current_setting('lms.test_session')::uuid, current_setting('lms.test_uid')::uuid);
insert into private.lms_user_roles(user_id) values (current_setting('lms.test_uid')::uuid);
insert into private.lms_terminal_sessions(token_hash, opened_by, opened_at, expires_at)
values (extensions.digest(repeat('e', 64), 'sha256'), current_setting('lms.test_uid')::uuid, now() - interval '9 hours', now() - interval '1 hour');
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('lms.test_uid'), 'role', 'authenticated', 'session_id', current_setting('lms.test_session'))::text, true);

set local role authenticated;
do $$ begin
  if not public.lms_is_technician() then raise exception 'QA: technician role/session were not recognized'; end if;
  perform public.lms_save_asset(jsonb_build_object(
    'id', current_setting('lms.test_asset'), 'name', 'SQL integration test instrument', 'model', 'TEST', 'manufacturer', 'Synthetic',
    'serial', current_setting('lms.test_asset') || '-SERIAL', 'amoNumber', current_setting('lms.test_asset') || '-AMO', 'room', 'V313', 'purchasedOn', ((now() at time zone 'Asia/Manila')::date - interval '6 years')::date,
    'lastCalibratedOn', ((now() at time zone 'Asia/Manila')::date - interval '3 years')::date, 'status', 'Available', 'condition', 'Serviceable / Good', 'remarks', 'Transaction-only synthetic fixture.'
  ), 'remove', null);
  begin
    update public.lms_assets set status = 'In Use' where id = current_setting('lms.test_asset');
    raise exception 'QA: technician could bypass atomic workflows through a direct table write';
  exception when insufficient_privilege then null; end;
end; $$;
do $$ begin perform set_config('lms.test_token', public.lms_open_terminal()->>'token', true); end; $$;
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

set local role anon;
do $$ declare result jsonb; begin
  begin
    perform public.lms_assets(null);
    raise exception 'QA: an uninitialized browser accessed the inventory';
  exception when sqlstate '28000' then null; end;
  begin
    perform public.lms_assets(repeat('e', 64));
    raise exception 'QA: expired terminal accessed the inventory';
  exception when sqlstate '28000' then null; end;
  begin
    perform count(*) from public.lms_assets;
    raise exception 'QA: anonymous role received a direct table grant';
  exception when insufficient_privilege then null; end;
  begin
    perform public.lms_technician_history(null);
    raise exception 'QA: anonymous role accessed technician history';
  exception when insufficient_privilege then null; end;
  if not (public.lms_terminal_status(current_setting('lms.test_token'))->>'unlocked')::boolean then raise exception 'QA: valid terminal did not unlock'; end if;
  result := public.lms_assets(current_setting('lms.test_token'));
  if not exists (select 1 from jsonb_array_elements(result) a where a->>'id' = current_setting('lms.test_asset') and (a->>'calibrationDue')::boolean and (a->>'replacementRecommended')::boolean) then
    raise exception 'QA: exact-anniversary lifecycle flags failed'; end if;
  begin
    perform public.lms_checkout(current_setting('lms.test_token'), current_setting('lms.test_asset'), 'SQL-STUDENT-ID', 'Thesis/Research', now() + interval '1 hour', false);
    raise exception 'QA: checkout without the borrowing agreement was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.lms_checkout(current_setting('lms.test_token'), current_setting('lms.test_asset'), 'SQL-STUDENT-ID', 'Thesis/Research', now() - interval '1 minute', true);
    raise exception 'QA: checkout with a due time in the past was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.lms_checkout(current_setting('lms.test_token'), current_setting('lms.test_asset'), 'SQL-STUDENT-ID', 'Instructional', null, true);
    raise exception 'QA: instructional checkout without a class end time was accepted';
  exception when invalid_parameter_value then null; end;
  -- A non-instructional checkout needs no due time; the block is rolled back so the asset stays available.
  begin
    perform public.lms_checkout(current_setting('lms.test_token'), current_setting('lms.test_asset'), 'SQL-STUDENT-ID', 'Others', null, true);
    raise exception using errcode = 'QA001', message = 'undo the no-due-time checkout';
  exception when sqlstate 'QA001' then null; end;
  perform public.lms_checkout(current_setting('lms.test_token'), current_setting('lms.test_asset'), 'SQL-STUDENT-ID', 'Thesis/Research', now() + interval '1 hour', true);
  if not exists (select 1 from jsonb_array_elements(public.lms_assets(current_setting('lms.test_token'))) a where a->>'id' = current_setting('lms.test_asset') and a ? 'dueAt' and a->>'amoNumber' = current_setting('lms.test_asset') || '-AMO') then
    raise exception 'QA: catalog did not show the due time and AMO number'; end if;
  begin
    perform public.lms_checkout(current_setting('lms.test_token'), current_setting('lms.test_asset'), 'SECOND-STUDENT', 'Others');
    raise exception 'QA: duplicate active checkout was accepted';
  exception when unique_violation then null; end;
  result := public.lms_history(current_setting('lms.test_token'), current_setting('lms.test_asset'));
  if result::text like '%borrowerId%' or result::text like '%studentId%' or result::text like '%SQL-STUDENT-ID%' then raise exception 'QA: student history leaked identity'; end if;
  begin
    perform public.lms_return(current_setting('lms.test_token'), current_setting('lms.test_asset'), -1, 'Serviceable / Good', 'Invalid return.');
    raise exception 'QA: negative utilization was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.lms_return(current_setting('lms.test_token'), current_setting('lms.test_asset'), 1000000, 'Serviceable / Good', 'Hours beyond the checkout time.');
    raise exception 'QA: hours beyond the time since checkout were accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.lms_return(current_setting('lms.test_token'), current_setting('lms.test_asset'), 0.26, 'Serviceable / Good', 'Just over the allowance.');
    raise exception 'QA: hours over the 0.25 h allowance were accepted';
  exception when invalid_parameter_value then null; end;
  perform public.lms_return(current_setting('lms.test_token'), current_setting('lms.test_asset'), 0.25, null, 'Returned after a synthetic test.');
  result := public.lms_history(current_setting('lms.test_token'), current_setting('lms.test_asset'));
  if result->0 ? 'inspectedAt' or result->0->>'condition' <> 'Serviceable / Good' or result->0->>'dueAt' is null then raise exception 'QA: a student return did not wait for technician inspection'; end if;
  begin
    perform public.lms_inspect_return((result->0->>'id')::uuid, 'Needs Repair', 'Reimbursement required', 'Broken probe.');
    raise exception 'QA: anonymous terminal inspected a return';
  exception when insufficient_privilege then null; end;
end; $$;
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('lms.test_uid'), 'role', 'authenticated', 'session_id', current_setting('lms.test_session'))::text, true);

set local role authenticated;
do $$ declare result jsonb; draft jsonb; report jsonb; row_data jsonb; today date := (now() at time zone 'Asia/Manila')::date; begin
  result := public.lms_technician_history(current_setting('lms.test_asset'));
  if jsonb_array_length(result) <> 1 or result->0->>'borrowerId' <> 'SQL-STUDENT-ID' or (result->0->>'hours')::numeric <> 0.25 then raise exception 'QA: private linkage or returned utilization failed'; end if;
  begin
    perform public.lms_inspect_return((result->0->>'id')::uuid, 'Needs Repair', 'Reimbursement required', '');
    raise exception 'QA: a reimbursement without notes was accepted';
  exception when invalid_parameter_value then null; end;
  perform public.lms_inspect_return((result->0->>'id')::uuid, 'Minor Wear', 'Reimbursement required', 'Cracked knob; replace before next term.');
  select a into draft from jsonb_array_elements(public.lms_assets(null)) a where a->>'id' = current_setting('lms.test_asset');
  if draft->>'condition' <> 'Minor Wear' then raise exception 'QA: inspection did not update the equipment condition'; end if;
  result := public.lms_history(null, current_setting('lms.test_asset'));
  if result->0->>'liability' <> 'Reimbursement required' or result->0->>'liabilityNotes' not like 'Cracked knob%' or result->0->>'inspectedAt' is null or result::text like '%SQL-STUDENT-ID%' then raise exception 'QA: inspection result was not visible without identity'; end if;
  report := public.lms_reports(today, today, 'V313');
  select a into row_data from jsonb_array_elements(report) a where a->>'Unit' like '%' || current_setting('lms.test_asset') || '%';
  if row_data is null or (select count(*) from jsonb_object_keys(row_data)) <> 5
    or not row_data ?& array['Unit','Date Purchased','Hours Utilized','Remarks','Condition']
    or row_data->>'Hours Utilized' not like '%Thesis/Research: 0.25 h%' then raise exception 'QA: inclusive five-column categorized report failed'; end if;
  if public.lms_reports(today, today, 'V302A')::text like '%' || current_setting('lms.test_asset') || '%' then raise exception 'QA: report room filter failed'; end if;
  begin
    perform public.lms_send_calibration(current_setting('lms.test_asset'), today, null);
    raise exception 'QA: missing estimated return was accepted';
  exception when invalid_parameter_value then null; end;
  select a into draft from jsonb_array_elements(public.lms_assets(null)) a where a->>'id' = current_setting('lms.test_asset');
  perform public.lms_save_asset(draft || jsonb_build_object('room', 'V302A'), 'replace', 'data:image/jpeg;base64,/9j/2Q==');
  select a into draft from jsonb_array_elements(public.lms_assets(null)) a where a->>'id' = current_setting('lms.test_asset');
  if draft->>'photoDataUrl' not like '/api/photos/%?v=%' or draft::text like '%data:image%' then raise exception 'QA: catalog embedded photo bytes instead of a gated pointer'; end if;
  if public.lms_photo(null, current_setting('lms.test_asset')) <> 'data:image/jpeg;base64,/9j/2Q==' then raise exception 'QA: single-photo read failed'; end if;
  begin
    perform public.lms_save_asset(draft || jsonb_build_object('room', 'V313'), 'replace', 'https://example.invalid/photo.jpg');
    raise exception 'QA: a remote photo URL was accepted';
  exception when invalid_parameter_value then null; end;
  select a into draft from jsonb_array_elements(public.lms_assets(null)) a where a->>'id' = current_setting('lms.test_asset');
  if draft->>'room' <> 'V302A' then raise exception 'QA: invalid photo save partially changed the asset'; end if;
  perform public.lms_save_asset(draft, 'remove', null);
  if public.lms_photo(null, current_setting('lms.test_asset')) is not null then raise exception 'QA: photo removal failed'; end if;
  perform public.lms_send_calibration(current_setting('lms.test_asset'), today, today + 3);
  perform public.lms_complete_calibration(current_setting('lms.test_asset'), today);
  select a into draft from jsonb_array_elements(public.lms_assets(null)) a where a->>'id' = current_setting('lms.test_asset');
  if draft->>'status' <> 'Available' or draft->>'remarks' not like '%Returned to V302A.%' or (draft->>'calibrationDue')::boolean then raise exception 'QA: calibration completion/room note failed'; end if;
  perform public.lms_delete_asset(current_setting('lms.test_asset'));
  begin
    perform public.lms_save_asset(draft, 'remove', null);
    raise exception 'QA: a deleted equipment ID was reused';
  exception when unique_violation then null; end;
  begin
    perform public.lms_save_asset(draft || jsonb_build_object('id', lower(current_setting('lms.test_asset'))), 'remove', null);
    raise exception 'QA: case-variant deleted equipment ID was reused';
  exception when unique_violation then null; end;
  if jsonb_array_length(public.lms_technician_history(current_setting('lms.test_asset'))) <> 1 then raise exception 'QA: deletion removed permanent usage history'; end if;
end; $$;

-- A signed-out technician JWT must lose its powers immediately, while the
-- separately issued student terminal continues until expiry or revocation.
reset role;
delete from auth.sessions where id = current_setting('lms.test_session')::uuid;
set local role authenticated;
do $$ begin
  if public.lms_is_technician() then raise exception 'QA: revoked technician JWT retained privileges'; end if;
  begin
    perform public.lms_open_terminal();
    raise exception 'QA: revoked technician JWT opened a new terminal';
  exception when insufficient_privilege then null; end;
end; $$;
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  perform public.lms_terminal_status(current_setting('lms.test_token'));
  perform public.lms_close_terminal(current_setting('lms.test_token'));
  begin
    perform public.lms_assets(current_setting('lms.test_token'));
    raise exception 'QA: revoked terminal still accessed inventory';
  exception when sqlstate '28000' then null; end;
end; $$;
reset role;

-- Fail if any LMS table lacks RLS or if a privileged body reaches public schema.
do $$ begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','private') and c.relname like 'lms_%' and c.relkind = 'r' and not c.relrowsecurity) then raise exception 'QA: an LMS table does not enable RLS'; end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'lms_%' and p.prosecdef) then raise exception 'QA: a SECURITY DEFINER function is in an exposed schema'; end if;
end; $$;
select 'All LMS SQL integration assertions passed; synthetic changes will be rolled back.' as result;
rollback;
