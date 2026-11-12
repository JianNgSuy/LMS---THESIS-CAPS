-- Module 7 fix for TC-18: a return could record any number of hours (1,000,000 h was accepted).
-- Utilized hours may not exceed the time the equipment was checked out, plus a 0.25 h allowance
-- that matches the 0.25 h input step and absorbs small clock differences.
-- Only the private return function changes; its signature, grants and callers stay the same.
create or replace function private.lms_return(p_asset_id text, p_hours numeric, p_condition text, p_remarks text)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; usage_uuid uuid; usage_start timestamptz; hours_limit numeric; begin
  if p_hours is null or p_hours <= 0 or p_hours >= 'Infinity'::numeric or p_hours = 'NaN'::numeric then raise exception using errcode = '22023', message = 'Utilized hours must be a positive finite number.'; end if;
  if p_condition is null or p_condition not in ('Serviceable / Good', 'Minor Wear', 'Needs Repair') then raise exception using errcode = '22023', message = 'Choose a valid physical condition.'; end if;
  if p_remarks is null or length(btrim(p_remarks)) not between 1 and 5000 then raise exception using errcode = '22023', message = 'Condition remarks are required and must be 5000 characters or fewer.'; end if;
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'In Use' then raise exception using errcode = '22023', message = 'Only assets currently in use can be returned.'; end if;
  select id, checked_out_at into usage_uuid, usage_start from public.lms_usage where asset_id = p_asset_id and returned_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The active checkout record could not be found.'; end if;
  hours_limit := greatest(0, floor((extract(epoch from (clock_timestamp() - usage_start)) / 3600 + 0.25) * 100) / 100);
  if p_hours > hours_limit then raise exception using errcode = '22023', message = format('Utilized hours cannot exceed the time since checkout (at most %s h).', rtrim(to_char(hours_limit, 'FM999999990.99'), '.')); end if;
  update public.lms_usage set returned_at = clock_timestamp(), hours = p_hours, condition = p_condition, remarks = btrim(p_remarks) where id = usage_uuid;
  update public.lms_assets set status = 'Available', condition = p_condition, remarks = btrim(p_remarks) where id = p_asset_id;
end; $$;
