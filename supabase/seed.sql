-- Synthetic development fixtures only. Run once on an empty LMS inventory.
-- This file never creates auth users, assigns technician roles, or seeds photos.
begin;
do $$ begin
  if exists (select 1 from public.lms_assets) then
    raise exception 'Demo seed requires an empty LMS inventory. Existing records were not changed.';
  end if;
end; $$;

with calendar as (select (now() at time zone 'Asia/Manila')::date as today)
insert into public.lms_assets(id, name, model, manufacturer, serial, room, purchased_on, last_calibrated_on, status, condition, remarks, transit_start, estimated_return)
select v.id, v.name, v.model, v.manufacturer, v.serial, v.room,
  (c.today - v.purchase_age)::date, (c.today - v.calibration_age)::date,
  v.status, v.condition, v.remarks,
  case when v.start_offset is not null then c.today + v.start_offset end,
  case when v.return_offset is not null then c.today + v.return_offset end
from calendar c cross join (values
  ('V313-OSC-001','Digital Storage Oscilloscope','DS1054Z','Rigol','DS1ZA224905173','V313',interval '2 years 40 days',interval '1 year 12 days','Available','Serviceable / Good','Four channels verified. Probe compensation checked.',null::integer,null::integer),
  ('V313-PSU-002','Programmable DC Power Supply','DP832','Rigol','DP8C224300721','V313',interval '2 years 20 days',interval '1 year 10 days','Available','Serviceable / Good','Three outputs operational. Leads inspected.',null,null),
  ('V313-FGN-003','Function Generator','33500B','Keysight','MY59003124','V313',interval '3 years 20 days',interval '1 year 25 days','In Use','Serviceable / Good','Last inspection passed. Currently in an instructional session.',null,null),
  ('V313-LGA-004','Logic Analyzer','Logic Pro 16','Saleae','SLP16-220843','V313',interval '2 years 10 days',interval '1 year 5 days','In Use','Minor Wear','Test clip housing shows cosmetic wear; all channels functional.',null,null),
  ('V313-SPA-005','Spectrum Analyzer','DSA815-TG','Rigol','DSA8A20310291','V313',interval '4 years 100 days',interval '3 years 18 days','Available','Serviceable / Good','Calibration interval reached. Technician review required.',null,null),
  ('V313-OSC-006','Digital Storage Oscilloscope','TBS1052B','Tektronix','C032684','V313',interval '6 years 30 days',interval '3 years 120 days','Available','Minor Wear','Calibration due; lifecycle replacement review recommended.',null,null),
  ('V313-PSU-007','Programmable DC Power Supply','E36312A','Keysight','MY60001638','V302A',interval '5 years 75 days',interval '1 year 20 days','Available','Serviceable / Good','Operating normally. Five-year replacement review recommended.',null,null),
  ('V313-SPA-008','Spectrum Analyzer','FPC1000','Rohde & Schwarz','1012.0000K03-10824','V313',interval '4 years 30 days',interval '3 years 30 days','In Transit / Out for Calibration','Serviceable / Good','Sent for scheduled calibration. Awaiting return to V313.',-7,5),
  ('V313-FGN-009','Function Generator','AFG1022','Tektronix','C018425','V313',interval '4 years 60 days',interval '3 years 45 days','In Transit / Out for Calibration','Needs Repair','Output instability reported. Calibration and service evaluation underway.',-12,-1),
  ('V313-LGA-010','Logic Analyzer','16861A','Keysight','MY56002091','V302A',interval '1 year 70 days',interval '90 days','Available','Serviceable / Good','Acquisition self-check passed; ready for use.',null,null)
) v(id,name,model,manufacturer,serial,room,purchase_age,calibration_age,status,condition,remarks,start_offset,return_offset);

with numbered as (select a.*, row_number() over (order by a.id) as n from public.lms_assets a), fixture_students as (
  select 'DEMO-' || (20240000 + (a.n - 1) * 100 + s.n)::text as student_id
  from numbered a cross join generate_series(1, 3) s(n)
  union all select 'DEMO-20240042' union all select 'DEMO-20240043'
) insert into private.lms_student_identities(id, student_id)
select md5('lms-demo-student-' || student_id)::uuid, student_id from fixture_students;

with numbered as (select a.*, row_number() over (order by a.id) as n from public.lms_assets a), fixtures as (
  select a.*, s.n as session_n, ((now() at time zone 'Asia/Manila')::date - (15 + (s.n - 1) * 12 + (a.n - 1))::integer) as usage_date
  from numbered a cross join generate_series(1, 3) s(n)
) insert into public.lms_usage(id, asset_id, category, checked_out_at, returned_at, hours, condition, remarks)
select md5('lms-demo-use-' || id || '-' || session_n::text)::uuid, id,
  (array['Instructional','Thesis/Research','Others'])[session_n],
  (usage_date::timestamp + interval '9 hours') at time zone 'Asia/Manila',
  (usage_date::timestamp + make_interval(hours => 11 + session_n)) at time zone 'Asia/Manila',
  2 + session_n, condition,
  (array['Practical laboratory session completed.','Research measurement session completed.','Equipment familiarization completed.'])[session_n]
from fixtures;

with numbered as (select a.*, row_number() over (order by a.id) as n from public.lms_assets a)
insert into private.lms_usage_students(usage_id, student_identity_id)
select md5('lms-demo-use-' || a.id || '-' || s.n::text)::uuid,
  md5('lms-demo-student-DEMO-' || (20240000 + (a.n - 1) * 100 + s.n)::text)::uuid
from numbered a cross join generate_series(1, 3) s(n);

insert into public.lms_usage(id, asset_id, category, checked_out_at, condition)
select md5('lms-demo-active-' || a.id)::uuid, a.id,
  case when a.id = 'V313-FGN-003' then 'Instructional' else 'Thesis/Research' end,
  now() - interval '1 hour', a.condition
from public.lms_assets a where a.status = 'In Use';
insert into private.lms_usage_students(usage_id, student_identity_id)
select md5('lms-demo-active-' || a.id)::uuid,
  md5('lms-demo-student-' || case when a.id = 'V313-FGN-003' then 'DEMO-20240042' else 'DEMO-20240043' end)::uuid
from public.lms_assets a where a.status = 'In Use';

commit;
