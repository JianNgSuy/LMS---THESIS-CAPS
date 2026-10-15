-- Initial LMS backend migration. Synthetic equipment is a separate optional seed.
-- Technician reads retain caller JWT + RLS. Atomic writes and anonymous terminal
-- operations use narrowly gated private SECURITY DEFINER functions. Application
-- roles have no direct table-write grants; public RPC wrappers remain invokers.
create schema if not exists private;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create table public.lms_rooms (
  code text primary key check (code in ('V313', 'V302A')),
  name text not null
);
insert into public.lms_rooms(code, name) values ('V313', 'CpE Laboratory V313'), ('V302A', 'CpE Laboratory V302A Storage');

create table private.lms_user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'technician' check (role = 'technician')
);
create table private.lms_terminal_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  opened_by uuid not null references auth.users(id) on delete cascade,
  opened_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '8 hours'),
  revoked_at timestamptz,
  check (expires_at > opened_at)
);
create index lms_terminal_sessions_opened_by_idx on private.lms_terminal_sessions(opened_by);

create table public.lms_assets (
  id text primary key check (length(btrim(id)) between 1 and 100 and id = btrim(id)),
  name text not null check (length(btrim(name)) between 1 and 200),
  model text not null check (length(btrim(model)) between 1 and 200),
  manufacturer text not null check (length(btrim(manufacturer)) between 1 and 200),
  serial text not null check (length(btrim(serial)) between 1 and 200),
  room text not null references public.lms_rooms(code),
  purchased_on date not null,
  last_calibrated_on date not null,
  status text not null default 'Available' check (status in ('Available', 'In Use', 'In Transit / Out for Calibration')),
  condition text not null default 'Serviceable / Good' check (condition in ('Serviceable / Good', 'Minor Wear', 'Needs Repair')),
  remarks text not null default '' check (length(remarks) <= 5000),
  transit_start date,
  estimated_return date,
  deleted_at timestamptz,
  check ((status = 'In Transit / Out for Calibration' and transit_start is not null and estimated_return is not null and estimated_return >= transit_start)
    or (status <> 'In Transit / Out for Calibration' and transit_start is null and estimated_return is null))
);
create unique index lms_assets_id_casefold_idx on public.lms_assets(lower(id));
create unique index lms_assets_serial_casefold_idx on public.lms_assets(lower(serial));
create index lms_assets_room_active_idx on public.lms_assets(room) where deleted_at is null;

create table public.lms_asset_photos (
  asset_id text primary key references public.lms_assets(id) on delete restrict,
  data_url text not null check (length(data_url) <= 500000 and data_url ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$'),
  updated_at timestamptz not null default clock_timestamp()
);
create table public.lms_usage (
  id uuid primary key default gen_random_uuid(),
  asset_id text not null references public.lms_assets(id) on delete restrict,
  category text not null check (category in ('Instructional', 'Thesis/Research', 'Others')),
  checked_out_at timestamptz not null default clock_timestamp(),
  returned_at timestamptz,
  hours numeric(10, 2) not null default 0 check (hours >= 0 and hours < 'Infinity'::numeric and hours <> 'NaN'::numeric),
  condition text not null check (condition in ('Serviceable / Good', 'Minor Wear', 'Needs Repair')),
  remarks text not null default '' check (length(remarks) <= 5000),
  check ((returned_at is null and hours = 0) or (returned_at is not null and returned_at >= checked_out_at and hours > 0))
);
create unique index lms_usage_one_active_idx on public.lms_usage(asset_id) where returned_at is null;
create index lms_usage_asset_return_idx on public.lms_usage(asset_id, returned_at);
create table private.lms_student_identities (
  id uuid primary key default gen_random_uuid(),
  student_id text not null unique check (length(btrim(student_id)) between 1 and 100 and student_id = upper(btrim(student_id)))
);
create table private.lms_usage_students (
  usage_id uuid primary key references public.lms_usage(id) on delete restrict,
  student_identity_id uuid not null references private.lms_student_identities(id) on delete restrict
);
create index lms_usage_students_identity_idx on private.lms_usage_students(student_identity_id);

alter table public.lms_rooms enable row level security;
alter table public.lms_assets enable row level security;
alter table public.lms_asset_photos enable row level security;
alter table public.lms_usage enable row level security;
alter table private.lms_user_roles enable row level security;
alter table private.lms_terminal_sessions enable row level security;
alter table private.lms_student_identities enable row level security;
alter table private.lms_usage_students enable row level security;

create function private.lms_is_technician()
returns boolean language sql stable security definer set search_path = ''
as $$ select auth.uid() is not null
  and exists (select 1 from private.lms_user_roles r where r.user_id = auth.uid() and r.role = 'technician')
  and exists (select 1 from auth.sessions s where s.user_id = auth.uid()
    and s.id = nullif(auth.jwt()->>'session_id', '')::uuid and (s.not_after is null or s.not_after > now())); $$;

create policy lms_roles_own on private.lms_user_roles for select to authenticated using ((select auth.uid()) = user_id);
create policy lms_rooms_technician on public.lms_rooms for select to authenticated using ((select private.lms_is_technician()));
create policy lms_assets_technician on public.lms_assets for all to authenticated using ((select private.lms_is_technician())) with check ((select private.lms_is_technician()));
create policy lms_photos_technician on public.lms_asset_photos for all to authenticated using ((select private.lms_is_technician())) with check ((select private.lms_is_technician()));
create policy lms_usage_technician on public.lms_usage for all to authenticated using ((select private.lms_is_technician())) with check ((select private.lms_is_technician()));
create policy lms_students_technician on private.lms_student_identities for all to authenticated using ((select private.lms_is_technician())) with check ((select private.lms_is_technician()));
create policy lms_links_technician on private.lms_usage_students for all to authenticated using ((select private.lms_is_technician())) with check ((select private.lms_is_technician()));

create function private.lms_assert_technician()
returns void language plpgsql stable security invoker set search_path = ''
as $$ begin
  if not private.lms_is_technician() then raise exception using errcode = '42501', message = 'Technician authentication is required.'; end if;
end; $$;

create function private.lms_assert_terminal(p_terminal_token text)
returns timestamptz language plpgsql stable security definer set search_path = ''
as $$ declare terminal_expiry timestamptz; begin
  if p_terminal_token is null or length(p_terminal_token) <> 64 or p_terminal_token !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '28000', message = 'This laboratory terminal is locked. Ask a technician to sign in.';
  end if;
  select s.expires_at into terminal_expiry from private.lms_terminal_sessions s
  join private.lms_user_roles r on r.user_id = s.opened_by and r.role = 'technician'
  where s.token_hash = extensions.digest(p_terminal_token, 'sha256') and s.revoked_at is null and s.expires_at > now();
  if terminal_expiry is null then raise exception using errcode = '28000', message = 'This laboratory terminal has expired or been locked. Ask a technician to sign in.'; end if;
  return terminal_expiry;
end; $$;

create function private.lms_open_terminal()
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$ declare raw_token text; terminal_expiry timestamptz; begin
  perform private.lms_assert_technician();
  raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into private.lms_terminal_sessions(token_hash, opened_by) values (extensions.digest(raw_token, 'sha256'), auth.uid()) returning expires_at into terminal_expiry;
  return jsonb_build_object('token', raw_token, 'expiresAt', terminal_expiry);
end; $$;
create function private.lms_terminal_status(p_terminal_token text)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select jsonb_build_object('unlocked', true, 'expiresAt', private.lms_assert_terminal(p_terminal_token)); $$;
create function private.lms_close_terminal(p_terminal_token text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin
  -- Idempotent locking also works after expiry, allowing an expired browser to
  -- receive a fresh terminal capability after technician reauthentication.
  if p_terminal_token is not null and p_terminal_token ~ '^[0-9a-f]{64}$' then
    update private.lms_terminal_sessions set revoked_at = coalesce(revoked_at, now()) where token_hash = extensions.digest(p_terminal_token, 'sha256');
  end if;
end; $$;

create function private.lms_url_encode(p_value text)
returns text language sql immutable strict security invoker set search_path = ''
as $$ select coalesce(string_agg(case when chr(get_byte(convert_to(p_value, 'UTF8'), n)) ~ '^[A-Za-z0-9_.~-]$'
  then chr(get_byte(convert_to(p_value, 'UTF8'), n)) else '%' || upper(lpad(to_hex(get_byte(convert_to(p_value, 'UTF8'), n)), 2, '0')) end, '' order by n), '')
  from generate_series(0, octet_length(convert_to(p_value, 'UTF8')) - 1) n; $$;

create function private.lms_asset_json(p_asset public.lms_assets)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select jsonb_strip_nulls(jsonb_build_object(
  'id', (p_asset).id, 'name', (p_asset).name, 'model', (p_asset).model, 'manufacturer', (p_asset).manufacturer,
  'serial', (p_asset).serial, 'room', (p_asset).room, 'purchasedOn', (p_asset).purchased_on, 'lastCalibratedOn', (p_asset).last_calibrated_on,
  'status', (p_asset).status, 'condition', (p_asset).condition, 'remarks', (p_asset).remarks,
  'calibrationDue', (now() at time zone 'Asia/Manila')::date >= ((p_asset).last_calibrated_on + interval '3 years')::date,
  'replacementRecommended', (now() at time zone 'Asia/Manila')::date >= ((p_asset).purchased_on + interval '5 years')::date,
  'transitStart', (p_asset).transit_start, 'estimatedReturn', (p_asset).estimated_return,
  'photoDataUrl', (select '/api/photos/' || private.lms_url_encode((p_asset).id) || '?v=' || extract(epoch from p.updated_at)::text from public.lms_asset_photos p where p.asset_id = (p_asset).id)
)); $$;

create function private.lms_assets()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select coalesce(jsonb_agg(private.lms_asset_json(a) order by a.id), '[]'::jsonb) from public.lms_assets a where a.deleted_at is null; $$;
create function private.lms_terminal_assets(p_terminal_token text)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$ begin perform private.lms_assert_terminal(p_terminal_token); return private.lms_assets(); end; $$;

create function private.lms_usage_json(p_usage public.lms_usage)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select jsonb_strip_nulls(jsonb_build_object('id', (p_usage).id, 'assetId', (p_usage).asset_id,
  'category', (p_usage).category, 'checkedOutAt', (p_usage).checked_out_at, 'returnedAt', (p_usage).returned_at,
  'hours', (p_usage).hours, 'condition', (p_usage).condition, 'remarks', (p_usage).remarks)); $$;
create function private.lms_history(p_asset_id text)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select coalesce(jsonb_agg(private.lms_usage_json(u) order by u.checked_out_at, u.id), '[]'::jsonb)
  from public.lms_usage u where p_asset_id is null or u.asset_id = p_asset_id; $$;
create function private.lms_terminal_history(p_terminal_token text, p_asset_id text)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$ begin perform private.lms_assert_terminal(p_terminal_token); return private.lms_history(p_asset_id); end; $$;
create function private.lms_technician_history(p_asset_id text)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$ declare result jsonb; begin
  perform private.lms_assert_technician();
  select coalesce(jsonb_agg(private.lms_usage_json(u) || jsonb_build_object('borrowerId', s.student_id) order by u.checked_out_at, u.id), '[]'::jsonb) into result
  from public.lms_usage u join private.lms_usage_students l on l.usage_id = u.id join private.lms_student_identities s on s.id = l.student_identity_id
  where p_asset_id is null or u.asset_id = p_asset_id;
  return result;
end; $$;

-- Internal implementations have no application EXECUTE grants. Only technician
-- and terminal wrappers call them after checking the appropriate capability.
create function private.lms_checkout(p_asset_id text, p_student_id text, p_category text)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; student_uuid uuid; usage_uuid uuid; student_value text; begin
  student_value := upper(btrim(p_student_id));
  if student_value is null or length(student_value) not between 1 and 100 then raise exception using errcode = '22023', message = 'Student ID is required and must be 100 characters or fewer.'; end if;
  if p_category is null or p_category not in ('Instructional', 'Thesis/Research', 'Others') then raise exception using errcode = '22023', message = 'Choose a valid usage category.'; end if;
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'Available' then raise exception using errcode = '23505', message = 'Only available assets can be checked out.'; end if;
  insert into private.lms_student_identities(student_id) values (student_value)
    on conflict (student_id) do update set student_id = excluded.student_id returning id into student_uuid;
  insert into public.lms_usage(asset_id, category, condition) values (p_asset_id, p_category, selected_asset.condition) returning id into usage_uuid;
  insert into private.lms_usage_students(usage_id, student_identity_id) values (usage_uuid, student_uuid);
  update public.lms_assets set status = 'In Use' where id = p_asset_id;
end; $$;
create function private.lms_terminal_checkout(p_terminal_token text, p_asset_id text, p_student_id text, p_category text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin perform private.lms_assert_terminal(p_terminal_token); perform private.lms_checkout(p_asset_id, p_student_id, p_category); end; $$;
create function private.lms_technician_checkout(p_asset_id text, p_student_id text, p_category text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin perform private.lms_assert_technician(); perform private.lms_checkout(p_asset_id, p_student_id, p_category); end; $$;

create function private.lms_return(p_asset_id text, p_hours numeric, p_condition text, p_remarks text)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; usage_uuid uuid; begin
  if p_hours is null or p_hours <= 0 or p_hours >= 'Infinity'::numeric or p_hours = 'NaN'::numeric then raise exception using errcode = '22023', message = 'Utilized hours must be a positive finite number.'; end if;
  if p_condition is null or p_condition not in ('Serviceable / Good', 'Minor Wear', 'Needs Repair') then raise exception using errcode = '22023', message = 'Choose a valid physical condition.'; end if;
  if p_remarks is null or length(btrim(p_remarks)) not between 1 and 5000 then raise exception using errcode = '22023', message = 'Condition remarks are required and must be 5000 characters or fewer.'; end if;
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'In Use' then raise exception using errcode = '22023', message = 'Only assets currently in use can be returned.'; end if;
  select id into usage_uuid from public.lms_usage where asset_id = p_asset_id and returned_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The active checkout record could not be found.'; end if;
  update public.lms_usage set returned_at = clock_timestamp(), hours = p_hours, condition = p_condition, remarks = btrim(p_remarks) where id = usage_uuid;
  update public.lms_assets set status = 'Available', condition = p_condition, remarks = btrim(p_remarks) where id = p_asset_id;
end; $$;
create function private.lms_terminal_return(p_terminal_token text, p_asset_id text, p_hours numeric, p_condition text, p_remarks text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin perform private.lms_assert_terminal(p_terminal_token); perform private.lms_return(p_asset_id, p_hours, p_condition, p_remarks); end; $$;
create function private.lms_technician_return(p_asset_id text, p_hours numeric, p_condition text, p_remarks text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ begin perform private.lms_assert_technician(); perform private.lms_return(p_asset_id, p_hours, p_condition, p_remarks); end; $$;

create function private.lms_parse_date(p_value text, p_label text)
returns date language plpgsql immutable security invoker set search_path = ''
as $$ begin
  if p_value is null or p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception using errcode = '22023', message = p_label || ' must be a valid YYYY-MM-DD date.'; end if;
  return p_value::date;
exception when datetime_field_overflow or invalid_datetime_format then
  raise exception using errcode = '22023', message = p_label || ' must be a valid calendar date.';
end; $$;

create function private.lms_save_asset(p_asset jsonb, p_photo_action text, p_photo_data text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ declare saved_asset_id text; selected_asset public.lms_assets%rowtype; existing boolean; purchase_date date; calibration_date date; start_date date; return_date date; photo_bytes bytea; today date := (now() at time zone 'Asia/Manila')::date; begin
  perform private.lms_assert_technician();
  if p_asset is null or jsonb_typeof(p_asset) <> 'object' then raise exception using errcode = '22023', message = 'Asset details are required.'; end if;
  saved_asset_id := btrim(p_asset->>'id');
  if saved_asset_id is null or length(saved_asset_id) not between 1 and 100 then raise exception using errcode = '22023', message = 'Asset ID is required and must be 100 characters or fewer.'; end if;
  if p_asset->>'room' is null or p_asset->>'room' not in ('V313', 'V302A') then raise exception using errcode = '22023', message = 'Choose V313 or V302A.'; end if;
  if p_asset->>'condition' is null or p_asset->>'condition' not in ('Serviceable / Good', 'Minor Wear', 'Needs Repair') then raise exception using errcode = '22023', message = 'Choose a valid physical condition.'; end if;
  if coalesce(length(btrim(p_asset->>'name')), 0) not between 1 and 200 or coalesce(length(btrim(p_asset->>'model')), 0) not between 1 and 200
    or coalesce(length(btrim(p_asset->>'manufacturer')), 0) not between 1 and 200 or coalesce(length(btrim(p_asset->>'serial')), 0) not between 1 and 200 then
    raise exception using errcode = '22023', message = 'Equipment name, model, manufacturer and serial number are required (maximum 200 characters each).'; end if;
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
  if not existing and coalesce(p_asset->>'status', '') <> 'Available' then raise exception using errcode = '22023', message = 'New equipment must start as Available.'; end if;
  if existing and selected_asset.status = 'In Transit / Out for Calibration' then
    start_date := private.lms_parse_date(p_asset->>'transitStart', 'Transit start date'); return_date := private.lms_parse_date(p_asset->>'estimatedReturn', 'Estimated return date');
    if start_date is null or return_date is null or start_date > today or return_date < start_date then raise exception using errcode = '22023', message = 'Valid transit start and estimated return dates are required.'; end if;
  end if;
  if existing then
    update public.lms_assets set name = btrim(p_asset->>'name'), model = btrim(p_asset->>'model'), manufacturer = btrim(p_asset->>'manufacturer'), serial = btrim(p_asset->>'serial'), room = p_asset->>'room', purchased_on = purchase_date, last_calibrated_on = calibration_date, condition = p_asset->>'condition', remarks = coalesce(p_asset->>'remarks', ''),
      transit_start = start_date, estimated_return = return_date where id = saved_asset_id;
  else
    insert into public.lms_assets(id, name, model, manufacturer, serial, room, purchased_on, last_calibrated_on, condition, remarks)
    values (saved_asset_id, btrim(p_asset->>'name'), btrim(p_asset->>'model'), btrim(p_asset->>'manufacturer'), btrim(p_asset->>'serial'), p_asset->>'room', purchase_date, calibration_date, p_asset->>'condition', coalesce(p_asset->>'remarks', ''));
  end if;
  if p_photo_action = 'remove' then delete from public.lms_asset_photos where asset_id = saved_asset_id;
  elsif p_photo_action = 'replace' then insert into public.lms_asset_photos(asset_id, data_url) values (saved_asset_id, p_photo_data)
    on conflict (asset_id) do update set data_url = excluded.data_url, updated_at = clock_timestamp(); end if;
end; $$;

create function private.lms_delete_asset(p_asset_id text)
returns void language plpgsql volatile security definer set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; begin
  perform private.lms_assert_technician();
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'Available' then raise exception using errcode = '22023', message = 'Return the equipment or complete calibration before deleting it.'; end if;
  update public.lms_assets set deleted_at = clock_timestamp() where id = p_asset_id;
  delete from public.lms_asset_photos where asset_id = p_asset_id;
end; $$;

create function private.lms_send_calibration(p_asset_id text, p_transit_start date, p_estimated_return date)
returns void language plpgsql volatile security definer set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; today date := (now() at time zone 'Asia/Manila')::date; begin
  perform private.lms_assert_technician();
  if p_transit_start is null or p_estimated_return is null or p_transit_start > today or p_estimated_return < p_transit_start then raise exception using errcode = '22023', message = 'Transit dates are required. Start cannot be in the future and return cannot precede start.'; end if;
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'Available' then raise exception using errcode = '22023', message = 'Only available equipment can be sent for calibration.'; end if;
  if today < (selected_asset.last_calibrated_on + interval '3 years')::date and today < (selected_asset.purchased_on + interval '5 years')::date and selected_asset.condition <> 'Needs Repair' then raise exception using errcode = '22023', message = 'This equipment has no lifecycle or repair flag.'; end if;
  update public.lms_assets set status = 'In Transit / Out for Calibration', transit_start = p_transit_start, estimated_return = p_estimated_return,
    remarks = 'Out for calibration since ' || p_transit_start::text || '. Estimated return: ' || p_estimated_return::text || '.' where id = p_asset_id;
end; $$;
create function private.lms_complete_calibration(p_asset_id text, p_calibration_date date)
returns void language plpgsql volatile security definer set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; today date := (now() at time zone 'Asia/Manila')::date; begin
  perform private.lms_assert_technician();
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'In Transit / Out for Calibration' then raise exception using errcode = '22023', message = 'This equipment is not out for calibration.'; end if;
  if p_calibration_date is null or p_calibration_date > today or p_calibration_date < selected_asset.transit_start then raise exception using errcode = '22023', message = 'Calibration date must be between transit start and today.'; end if;
  update public.lms_assets set status = 'Available', last_calibrated_on = p_calibration_date, transit_start = null, estimated_return = null,
    remarks = 'Calibration completed ' || p_calibration_date::text || '. Returned to ' || selected_asset.room || '.' where id = p_asset_id;
end; $$;

create function private.lms_reports(p_from date, p_to date, p_room text)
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
    'Unit', a.name || ' · ' || a.id || ' / ' || a.serial,
    'Date Purchased', a.purchased_on::text,
    'Hours Utilized', coalesce(t.total, 0)::text || ' h (Instructional: ' || coalesce(t.instructional, 0)::text || ' h; Thesis/Research: ' || coalesce(t.research, 0)::text || ' h; Others: ' || coalesce(t.others, 0)::text || ' h)',
    'Remarks', a.remarks, 'Condition', a.condition) order by a.id), '[]'::jsonb) into result
  from public.lms_assets a left join totals t on t.asset_id = a.id where a.room = p_room and (a.deleted_at is null or t.asset_id is not null);
  return result;
end; $$;
create function private.lms_photo(p_asset_id text)
returns text language sql stable security invoker set search_path = ''
as $$ select p.data_url from public.lms_asset_photos p join public.lms_assets a on a.id = p.asset_id where p.asset_id = p_asset_id and a.deleted_at is null; $$;
create function private.lms_terminal_photo(p_terminal_token text, p_asset_id text)
returns text language plpgsql stable security definer set search_path = ''
as $$ begin perform private.lms_assert_terminal(p_terminal_token); return private.lms_photo(p_asset_id); end; $$;

-- No persisted alert state: both the daily check and catalog evaluate current dates.
-- This function is not granted to application roles; pg_cron executes it as owner.
create function private.lms_daily_maintenance()
returns table (calibration_due bigint, replacement_recommended bigint)
language plpgsql volatile security invoker set search_path = ''
as $$ begin
  delete from private.lms_terminal_sessions where expires_at <= now() or revoked_at is not null;
  return query select
    count(*) filter (where (now() at time zone 'Asia/Manila')::date >= (a.last_calibrated_on + interval '3 years')::date),
    count(*) filter (where (now() at time zone 'Asia/Manila')::date >= (a.purchased_on + interval '5 years')::date)
  from public.lms_assets a where a.deleted_at is null;
end; $$;

-- Public RPC contracts. No SECURITY DEFINER function lives in an exposed schema.
create function public.lms_is_technician() returns boolean language sql stable security invoker set search_path = '' as $$ select private.lms_is_technician(); $$;
create function public.lms_open_terminal() returns jsonb language sql volatile security invoker set search_path = '' as $$ select private.lms_open_terminal(); $$;
create function public.lms_terminal_status(p_terminal_token text) returns jsonb language sql stable security invoker set search_path = '' as $$ select private.lms_terminal_status(p_terminal_token); $$;
create function public.lms_close_terminal(p_terminal_token text) returns void language sql volatile security invoker set search_path = '' as $$ select private.lms_close_terminal(p_terminal_token); $$;
create function public.lms_assets(p_terminal_token text default null) returns jsonb language plpgsql stable security invoker set search_path = '' as $$ begin
  if private.lms_is_technician() then return private.lms_assets(); end if;
  return private.lms_terminal_assets(p_terminal_token);
end; $$;
create function public.lms_history(p_terminal_token text default null, p_asset_id text default null) returns jsonb language plpgsql stable security invoker set search_path = '' as $$ begin
  if private.lms_is_technician() then return private.lms_history(p_asset_id); end if;
  return private.lms_terminal_history(p_terminal_token, p_asset_id);
end; $$;
create function public.lms_technician_history(p_asset_id text default null) returns jsonb language sql stable security invoker set search_path = '' as $$ select private.lms_technician_history(p_asset_id); $$;
create function public.lms_checkout(p_terminal_token text, p_asset_id text, p_student_id text, p_category text) returns void language plpgsql volatile security invoker set search_path = '' as $$ begin
  if private.lms_is_technician() then perform private.lms_technician_checkout(p_asset_id, p_student_id, p_category); else perform private.lms_terminal_checkout(p_terminal_token, p_asset_id, p_student_id, p_category); end if;
end; $$;
create function public.lms_return(p_terminal_token text, p_asset_id text, p_hours numeric, p_condition text, p_remarks text) returns void language plpgsql volatile security invoker set search_path = '' as $$ begin
  if private.lms_is_technician() then perform private.lms_technician_return(p_asset_id, p_hours, p_condition, p_remarks); else perform private.lms_terminal_return(p_terminal_token, p_asset_id, p_hours, p_condition, p_remarks); end if;
end; $$;
create function public.lms_save_asset(p_asset jsonb, p_photo_action text, p_photo_data text default null) returns void language sql volatile security invoker set search_path = '' as $$ select private.lms_save_asset(p_asset, p_photo_action, p_photo_data); $$;
create function public.lms_delete_asset(p_asset_id text) returns void language sql volatile security invoker set search_path = '' as $$ select private.lms_delete_asset(p_asset_id); $$;
create function public.lms_send_calibration(p_asset_id text, p_transit_start date, p_estimated_return date) returns void language sql volatile security invoker set search_path = '' as $$ select private.lms_send_calibration(p_asset_id, p_transit_start, p_estimated_return); $$;
create function public.lms_complete_calibration(p_asset_id text, p_calibration_date date) returns void language sql volatile security invoker set search_path = '' as $$ select private.lms_complete_calibration(p_asset_id, p_calibration_date); $$;
create function public.lms_reports(p_from date, p_to date, p_room text) returns jsonb language sql stable security invoker set search_path = '' as $$ select private.lms_reports(p_from, p_to, p_room); $$;
create function public.lms_photo(p_terminal_token text, p_asset_id text) returns text language plpgsql stable security invoker set search_path = '' as $$ begin
  if private.lms_is_technician() then return private.lms_photo(p_asset_id); end if;
  return private.lms_terminal_photo(p_terminal_token, p_asset_id);
end; $$;

-- Remove automatic grants, then expose only the reviewed interfaces.
revoke all on public.lms_rooms, public.lms_assets, public.lms_asset_photos, public.lms_usage from public, anon, authenticated;
revoke all on private.lms_user_roles, private.lms_terminal_sessions, private.lms_student_identities, private.lms_usage_students from public, anon, authenticated;
do $$ declare item record; begin
  for item in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname like 'lms_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', item.signature);
  end loop;
end; $$;
grant usage on schema private to anon, authenticated;
grant select on public.lms_rooms to authenticated;
grant select on public.lms_assets, public.lms_usage, public.lms_asset_photos to authenticated;
grant select on private.lms_user_roles to authenticated;
grant select on private.lms_student_identities, private.lms_usage_students to authenticated;

grant execute on function private.lms_is_technician(), private.lms_terminal_status(text), private.lms_close_terminal(text),
  private.lms_terminal_assets(text), private.lms_terminal_history(text,text), private.lms_terminal_checkout(text,text,text,text),
  private.lms_terminal_return(text,text,numeric,text,text), private.lms_terminal_photo(text,text), private.lms_assert_terminal(text)
to anon, authenticated;
grant execute on function private.lms_assert_technician(), private.lms_open_terminal(), private.lms_url_encode(text), private.lms_asset_json(public.lms_assets),
  private.lms_assets(), private.lms_usage_json(public.lms_usage), private.lms_history(text), private.lms_technician_history(text),
  private.lms_technician_checkout(text,text,text), private.lms_technician_return(text,numeric,text,text), private.lms_save_asset(jsonb,text,text), private.lms_delete_asset(text),
  private.lms_send_calibration(text,date,date), private.lms_complete_calibration(text,date), private.lms_reports(date,date,text), private.lms_photo(text)
to authenticated;

do $$ declare item record; begin
  for item in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'lms_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', item.signature);
  end loop;
end; $$;
grant execute on function public.lms_is_technician(), public.lms_terminal_status(text), public.lms_close_terminal(text),
  public.lms_assets(text), public.lms_history(text,text), public.lms_checkout(text,text,text,text), public.lms_return(text,text,numeric,text,text), public.lms_photo(text,text)
to anon, authenticated;
grant execute on function public.lms_open_terminal(), public.lms_technician_history(text), public.lms_save_asset(jsonb,text,text),
  public.lms_delete_asset(text), public.lms_send_calibration(text,date,date), public.lms_complete_calibration(text,date), public.lms_reports(date,date,text)
to authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $cron$select cron.schedule('lms-daily-lifecycle-check', '0 16 * * *', 'select * from private.lms_daily_maintenance()')$cron$;
  else
    raise notice 'Enable pg_cron and schedule lms-daily-lifecycle-check at 0 16 * * * UTC for midnight Asia/Manila. Catalog alerts already evaluate live dates.';
  end if;
end; $$;

notify pgrst, 'reload schema';
