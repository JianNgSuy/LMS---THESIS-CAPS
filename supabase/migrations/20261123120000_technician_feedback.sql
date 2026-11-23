-- Integration Review (Module 9) technician feedback, actions A-2 to A-5.
--   A-2  DLSU AMO serial number beside the product serial number.
--   A-3  Technicians, not students, record the condition after inspecting a return,
--        plus a replacement / reimbursement status that students can see.
--   A-4  Each checkout has a due time 15 minutes before the class ends (computed by the API);
--        overdue checkouts are listed on the Overdue & notices page.
--   A-5  The student acknowledges the liability disclosure before checkout.
-- Additive only: existing columns, RPC signatures and grants keep working, so the
-- deployed API stays compatible while this migration is applied.

alter table public.lms_assets add column amo_number text
  check (amo_number is null or (length(amo_number) between 1 and 100 and amo_number = btrim(amo_number)));
create unique index lms_assets_amo_casefold_idx on public.lms_assets(lower(amo_number)) where amo_number is not null;

alter table public.lms_usage
  add column due_at timestamptz,
  add column liability_acknowledged_at timestamptz,
  add column inspected_at timestamptz,
  add column inspected_by uuid references auth.users(id) on delete set null,
  add column liability text not null default 'None'
    check (liability in ('None', 'Replacement required', 'Reimbursement required', 'Settled')),
  add column liability_notes text not null default '' check (length(liability_notes) <= 2000);
-- Returns recorded before this change already carried a condition entered at return.
update public.lms_usage set inspected_at = returned_at where returned_at is not null and inspected_at is null;
create index lms_usage_pending_inspection_idx on public.lms_usage(returned_at) where returned_at is not null and inspected_at is null;

create or replace function private.lms_asset_json(p_asset public.lms_assets)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select jsonb_strip_nulls(jsonb_build_object(
  'id', (p_asset).id, 'name', (p_asset).name, 'model', (p_asset).model, 'manufacturer', (p_asset).manufacturer,
  'serial', (p_asset).serial, 'amoNumber', (p_asset).amo_number, 'room', (p_asset).room, 'purchasedOn', (p_asset).purchased_on, 'lastCalibratedOn', (p_asset).last_calibrated_on,
  'status', (p_asset).status, 'condition', (p_asset).condition, 'remarks', (p_asset).remarks,
  'calibrationDue', (now() at time zone 'Asia/Manila')::date >= ((p_asset).last_calibrated_on + interval '3 years')::date,
  'replacementRecommended', (now() at time zone 'Asia/Manila')::date >= ((p_asset).purchased_on + interval '5 years')::date,
  'transitStart', (p_asset).transit_start, 'estimatedReturn', (p_asset).estimated_return,
  'dueAt', (select u.due_at from public.lms_usage u where u.asset_id = (p_asset).id and u.returned_at is null),
  'photoDataUrl', (select '/api/photos/' || private.lms_url_encode((p_asset).id) || '?v=' || extract(epoch from p.updated_at)::text from public.lms_asset_photos p where p.asset_id = (p_asset).id)
)); $$;

-- Public usage shape: no identity. The liability notes are written by technicians for the student to read.
create or replace function private.lms_usage_json(p_usage public.lms_usage)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select jsonb_strip_nulls(jsonb_build_object('id', (p_usage).id, 'assetId', (p_usage).asset_id,
  'category', (p_usage).category, 'checkedOutAt', (p_usage).checked_out_at, 'returnedAt', (p_usage).returned_at,
  'hours', (p_usage).hours, 'condition', (p_usage).condition, 'remarks', (p_usage).remarks,
  'dueAt', (p_usage).due_at, 'inspectedAt', (p_usage).inspected_at, 'liability', (p_usage).liability,
  'liabilityNotes', nullif((p_usage).liability_notes, ''))); $$;

-- Checkout with a due time and the liability acknowledgement (A-4, A-5).
create function private.lms_checkout(p_asset_id text, p_student_id text, p_category text, p_due_at timestamptz, p_acknowledged boolean)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ begin
  if p_acknowledged is distinct from true then raise exception using errcode = '22023', message = 'Read and accept the borrowing agreement before checkout.'; end if;
  if p_due_at is null or p_due_at <= clock_timestamp() then raise exception using errcode = '22023', message = 'Equipment is due 15 minutes before your class ends. Choose a class end time at least 15 minutes from now.'; end if;
  if p_due_at > clock_timestamp() + interval '14 days' then raise exception using errcode = '22023', message = 'The due time must be within 14 days.'; end if;
  perform private.lms_checkout(p_asset_id, p_student_id, p_category);
  update public.lms_usage set due_at = p_due_at, liability_acknowledged_at = clock_timestamp() where asset_id = p_asset_id and returned_at is null;
end; $$;
create function private.lms_terminal_checkout(p_terminal_token text, p_asset_id text, p_student_id text, p_category text, p_due_at timestamptz, p_acknowledged boolean)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin perform private.lms_assert_terminal(p_terminal_token); perform private.lms_checkout(p_asset_id, p_student_id, p_category, p_due_at, p_acknowledged); end; $$;
create function private.lms_technician_checkout(p_asset_id text, p_student_id text, p_category text, p_due_at timestamptz, p_acknowledged boolean)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin perform private.lms_assert_technician(); perform private.lms_checkout(p_asset_id, p_student_id, p_category, p_due_at, p_acknowledged); end; $$;
create function public.lms_checkout(p_terminal_token text, p_asset_id text, p_student_id text, p_category text, p_due_at timestamptz, p_acknowledged boolean)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ begin
  if private.lms_is_technician() then perform private.lms_technician_checkout(p_asset_id, p_student_id, p_category, p_due_at, p_acknowledged);
  else perform private.lms_terminal_checkout(p_terminal_token, p_asset_id, p_student_id, p_category, p_due_at, p_acknowledged); end if;
end; $$;

-- Return (A-3). The condition is optional: a student return leaves the equipment's
-- condition unchanged and waits for a technician inspection. A technician who enters
-- the condition while recording the return inspects it at the same time.
create or replace function private.lms_return(p_asset_id text, p_hours numeric, p_condition text, p_remarks text)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; usage_uuid uuid; usage_start timestamptz; hours_limit numeric; inspected boolean; begin
  if p_hours is null or p_hours <= 0 or p_hours >= 'Infinity'::numeric or p_hours = 'NaN'::numeric then raise exception using errcode = '22023', message = 'Utilized hours must be a positive finite number.'; end if;
  if p_condition is not null and p_condition not in ('Serviceable / Good', 'Minor Wear', 'Needs Repair') then raise exception using errcode = '22023', message = 'Choose a valid physical condition.'; end if;
  if p_remarks is null or length(btrim(p_remarks)) not between 1 and 5000 then raise exception using errcode = '22023', message = 'Condition remarks are required and must be 5000 characters or fewer.'; end if;
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'In Use' then raise exception using errcode = '22023', message = 'Only assets currently in use can be returned.'; end if;
  select id, checked_out_at into usage_uuid, usage_start from public.lms_usage where asset_id = p_asset_id and returned_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The active checkout record could not be found.'; end if;
  hours_limit := greatest(0, floor((extract(epoch from (clock_timestamp() - usage_start)) / 3600 + 0.25) * 100) / 100);
  if p_hours > hours_limit then raise exception using errcode = '22023', message = format('Utilized hours cannot exceed the time since checkout (at most %s h).', rtrim(to_char(hours_limit, 'FM999999990.99'), '.')); end if;
  inspected := p_condition is not null and private.lms_is_technician();
  update public.lms_usage set returned_at = clock_timestamp(), hours = p_hours, remarks = btrim(p_remarks),
    condition = case when inspected then p_condition else selected_asset.condition end,
    inspected_at = case when inspected then clock_timestamp() end, inspected_by = case when inspected then auth.uid() end
  where id = usage_uuid;
  update public.lms_assets set status = 'Available', remarks = btrim(p_remarks), condition = case when inspected then p_condition else condition end where id = p_asset_id;
end; $$;

-- Technician inspection of a returned checkout (A-3). Can be repeated, e.g. to mark a charge Settled.
create function private.lms_inspect_return(p_usage_id uuid, p_condition text, p_liability text, p_notes text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ declare selected_usage public.lms_usage%rowtype; notes text := btrim(coalesce(p_notes, '')); begin
  perform private.lms_assert_technician();
  if p_condition is null or p_condition not in ('Serviceable / Good', 'Minor Wear', 'Needs Repair') then raise exception using errcode = '22023', message = 'Choose a valid physical condition.'; end if;
  if p_liability is null or p_liability not in ('None', 'Replacement required', 'Reimbursement required', 'Settled') then raise exception using errcode = '22023', message = 'Choose a valid replacement or reimbursement status.'; end if;
  if length(notes) > 2000 then raise exception using errcode = '22023', message = 'Notes for the student must be 2000 characters or fewer.'; end if;
  if p_liability in ('Replacement required', 'Reimbursement required') and notes = '' then raise exception using errcode = '22023', message = 'Describe the damage and what the student must replace or pay.'; end if;
  select * into selected_usage from public.lms_usage where id = p_usage_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected return record could not be found.'; end if;
  if selected_usage.returned_at is null then raise exception using errcode = '22023', message = 'Only returned equipment can be inspected.'; end if;
  update public.lms_usage set condition = p_condition, liability = p_liability, liability_notes = notes, inspected_at = clock_timestamp(), inspected_by = auth.uid() where id = p_usage_id;
  -- The equipment's current condition follows its most recent checkout only.
  if not exists (select 1 from public.lms_usage u where u.asset_id = selected_usage.asset_id and u.checked_out_at > selected_usage.checked_out_at) then
    update public.lms_assets set condition = p_condition where id = selected_usage.asset_id;
  end if;
end; $$;
create function public.lms_inspect_return(p_usage_id uuid, p_condition text, p_liability text, p_notes text default '')
returns void language sql volatile security invoker set search_path = '' as $$ select private.lms_inspect_return(p_usage_id, p_condition, p_liability, p_notes); $$;

-- Report Unit column shows the DLSU AMO number when one is recorded (A-2).
create or replace function private.lms_reports(p_from date, p_to date, p_room text)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$ declare result jsonb; begin
  perform private.lms_assert_technician();
  if p_from is null or p_to is null or p_from > p_to or p_room is null or p_room not in ('V313', 'V302A') then raise exception using errcode = '22023', message = 'Choose a valid room and inclusive date range.'; end if;
  with totals as (
    select u.asset_id, sum(u.hours) as total,
      coalesce(sum(u.hours) filter (where u.category = 'Instructional'), 0) as instructional,
      coalesce(sum(u.hours) filter (where u.category = 'Thesis/Research'), 0) as research,
      coalesce(sum(u.hours) filter (where u.category = 'Others'), 0) as others
    from public.lms_usage u where u.returned_at >= (p_from::timestamp at time zone 'Asia/Manila')
      and u.returned_at < ((p_to + 1)::timestamp at time zone 'Asia/Manila') group by u.asset_id
  ) select coalesce(jsonb_agg(jsonb_build_object(
    'Unit', a.name || ' · ' || a.id || coalesce(' · AMO ' || a.amo_number, '') || ' / ' || a.serial,
    'Date Purchased', a.purchased_on::text,
    'Hours Utilized', coalesce(t.total, 0)::text || ' h (Instructional: ' || coalesce(t.instructional, 0)::text || ' h; Thesis/Research: ' || coalesce(t.research, 0)::text || ' h; Others: ' || coalesce(t.others, 0)::text || ' h)',
    'Remarks', a.remarks, 'Condition', a.condition) order by a.id), '[]'::jsonb) into result
  from public.lms_assets a left join totals t on t.asset_id = a.id where a.room = p_room and (a.deleted_at is null or t.asset_id is not null);
  return result;
end; $$;

create or replace function private.lms_save_asset(p_asset jsonb, p_photo_action text, p_photo_data text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ declare saved_asset_id text; amo_value text; selected_asset public.lms_assets%rowtype; existing boolean; purchase_date date; calibration_date date; start_date date; return_date date; photo_bytes bytea; today date := (now() at time zone 'Asia/Manila')::date; begin
  perform private.lms_assert_technician();
  if p_asset is null or jsonb_typeof(p_asset) <> 'object' then raise exception using errcode = '22023', message = 'Asset details are required.'; end if;
  saved_asset_id := btrim(p_asset->>'id');
  if saved_asset_id is null or length(saved_asset_id) not between 1 and 100 then raise exception using errcode = '22023', message = 'Asset ID is required and must be 100 characters or fewer.'; end if;
  if p_asset->>'room' is null or p_asset->>'room' not in ('V313', 'V302A') then raise exception using errcode = '22023', message = 'Choose V313 or V302A.'; end if;
  if p_asset->>'condition' is null or p_asset->>'condition' not in ('Serviceable / Good', 'Minor Wear', 'Needs Repair') then raise exception using errcode = '22023', message = 'Choose a valid physical condition.'; end if;
  if coalesce(length(btrim(p_asset->>'name')), 0) not between 1 and 200 or coalesce(length(btrim(p_asset->>'model')), 0) not between 1 and 200
    or coalesce(length(btrim(p_asset->>'manufacturer')), 0) not between 1 and 200 or coalesce(length(btrim(p_asset->>'serial')), 0) not between 1 and 200 then
    raise exception using errcode = '22023', message = 'Equipment name, model, manufacturer and product serial number are required (maximum 200 characters each).'; end if;
  amo_value := nullif(btrim(coalesce(p_asset->>'amoNumber', '')), '');
  if amo_value is not null and length(amo_value) > 100 then raise exception using errcode = '22023', message = 'DLSU AMO serial number must be 100 characters or fewer.'; end if;
  purchase_date := private.lms_parse_date(p_asset->>'purchasedOn', 'Purchase date'); calibration_date := private.lms_parse_date(p_asset->>'lastCalibratedOn', 'Last calibration date');
  if purchase_date is null or calibration_date is null or purchase_date > today or calibration_date > today then raise exception using errcode = '22023', message = 'Purchase and calibration dates are required and cannot be in the future.'; end if;
  if length(coalesce(p_asset->>'remarks', '')) > 5000 then raise exception using errcode = '22023', message = 'Remarks must be 5000 characters or fewer.'; end if;
  if p_photo_action is null or p_photo_action not in ('keep', 'replace', 'remove') then raise exception using errcode = '22023', message = 'Choose a valid photo action.'; end if;
  if p_photo_action = 'replace' then
    if p_photo_data is null or length(p_photo_data) > 500000 or p_photo_data !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$' then raise exception using errcode = '22023', message = 'Equipment photo must be a JPEG, PNG or WebP upload of 500000 characters or fewer.'; end if;
    photo_bytes := decode(split_part(p_photo_data, ',', 2), 'base64');
    if not ((p_photo_data like 'data:image/jpeg;%' and octet_length(photo_bytes) >= 3 and substring(photo_bytes from 1 for 3) = decode('ffd8ff', 'hex'))
      or (p_photo_data like 'data:image/png;%' and octet_length(photo_bytes) >= 8 and substring(photo_bytes from 1 for 8) = decode('89504e470d0a1a0a', 'hex'))
      or (p_photo_data like 'data:image/webp;%' and octet_length(photo_bytes) >= 12 and substring(photo_bytes from 1 for 4) = decode('52494646', 'hex') and substring(photo_bytes from 9 for 4) = decode('57454250', 'hex'))) then raise exception using errcode = '22023', message = 'Equipment photo data does not match its image format.'; end if;
  end if;
  select * into selected_asset from public.lms_assets where id = saved_asset_id for update; existing := found;
  if existing and selected_asset.deleted_at is not null then raise exception using errcode = '23505', message = 'That Asset ID is reserved by permanent equipment history.'; end if;
  if existing and coalesce(p_asset->>'status', '') <> selected_asset.status then raise exception using errcode = '22023', message = 'Use checkout, return or calibration to change status.'; end if;
  if not existing and amo_value is null then raise exception using errcode = '22023', message = 'DLSU AMO serial number is required for new equipment.'; end if;
  if not existing and coalesce(p_asset->>'status', '') <> 'Available' then raise exception using errcode = '22023', message = 'New equipment must start as Available.'; end if;
  if existing and selected_asset.status = 'In Transit / Out for Calibration' then
    start_date := private.lms_parse_date(p_asset->>'transitStart', 'Transit start date'); return_date := private.lms_parse_date(p_asset->>'estimatedReturn', 'Estimated return date');
    if start_date is null or return_date is null or start_date > today or return_date < start_date then raise exception using errcode = '22023', message = 'Valid transit start and estimated return dates are required.'; end if;
  end if;
  if existing then
    update public.lms_assets set name = btrim(p_asset->>'name'), model = btrim(p_asset->>'model'), manufacturer = btrim(p_asset->>'manufacturer'), serial = btrim(p_asset->>'serial'), amo_number = amo_value, room = p_asset->>'room', purchased_on = purchase_date, last_calibrated_on = calibration_date, condition = p_asset->>'condition', remarks = coalesce(p_asset->>'remarks', ''),
      transit_start = start_date, estimated_return = return_date where id = saved_asset_id;
  else
    insert into public.lms_assets(id, name, model, manufacturer, serial, amo_number, room, purchased_on, last_calibrated_on, condition, remarks)
    values (saved_asset_id, btrim(p_asset->>'name'), btrim(p_asset->>'model'), btrim(p_asset->>'manufacturer'), btrim(p_asset->>'serial'), amo_value, p_asset->>'room', purchase_date, calibration_date, p_asset->>'condition', coalesce(p_asset->>'remarks', ''));
  end if;
  if p_photo_action = 'remove' then delete from public.lms_asset_photos where asset_id = saved_asset_id;
  elsif p_photo_action = 'replace' then insert into public.lms_asset_photos(asset_id, data_url) values (saved_asset_id, p_photo_data)
    on conflict (asset_id) do update set data_url = excluded.data_url, updated_at = clock_timestamp(); end if;
end; $$;

-- Grants: new functions start with no application access, then expose only the reviewed interfaces.
revoke all on function private.lms_checkout(text, text, text, timestamptz, boolean), private.lms_terminal_checkout(text, text, text, text, timestamptz, boolean),
  private.lms_technician_checkout(text, text, text, timestamptz, boolean), private.lms_inspect_return(uuid, text, text, text),
  public.lms_checkout(text, text, text, text, timestamptz, boolean), public.lms_inspect_return(uuid, text, text, text) from public, anon, authenticated;
grant execute on function private.lms_terminal_checkout(text, text, text, text, timestamptz, boolean) to anon, authenticated;
grant execute on function private.lms_technician_checkout(text, text, text, timestamptz, boolean), private.lms_inspect_return(uuid, text, text, text) to authenticated;
grant execute on function public.lms_checkout(text, text, text, text, timestamptz, boolean) to anon, authenticated;
grant execute on function public.lms_inspect_return(uuid, text, text, text) to authenticated;

notify pgrst, 'reload schema';
