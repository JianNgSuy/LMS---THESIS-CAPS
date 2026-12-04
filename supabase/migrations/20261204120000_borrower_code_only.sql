-- Borrower codes replace student IDs (4 December 2026).
--
-- The thesis (SO4, Methodology "Cloud AMS", Ethics) and the ethics clearance state that no
-- student ID number is collected or stored anywhere, including the technician-only history.
-- A borrower is identified only by a random six-character code (letters and digits) issued
-- on the paper borrowing form; the code is not derived from a student number.
--
-- WARNING: this migration permanently deletes every stored student ID and its links to usage
-- records. Usage records themselves (asset, times, hours, condition, remarks) are kept.
-- Export anything you still need before applying it.
--
-- The RPC parameter is still named p_student_id so that grants and the API contract keep
-- working; it now carries the borrower code.

delete from private.lms_usage_students;
delete from private.lms_student_identities;

alter table private.lms_student_identities rename to lms_borrower_codes;
alter table private.lms_borrower_codes rename column student_id to borrower_code;
alter table private.lms_borrower_codes drop constraint if exists lms_student_identities_student_id_check;
alter table private.lms_borrower_codes add constraint lms_borrower_codes_format check (borrower_code ~ '^[A-Z0-9]{6}$');

alter table private.lms_usage_students rename to lms_usage_borrowers;
alter table private.lms_usage_borrowers rename column student_identity_id to borrower_code_id;
alter index private.lms_usage_students_identity_idx rename to lms_usage_borrowers_code_idx;

create or replace function private.lms_technician_history(p_asset_id text)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$ declare result jsonb; begin
  perform private.lms_assert_technician();
  select coalesce(jsonb_agg(private.lms_usage_json(u) || jsonb_build_object('borrowerId', b.borrower_code) order by u.checked_out_at, u.id), '[]'::jsonb) into result
  from public.lms_usage u join private.lms_usage_borrowers l on l.usage_id = u.id join private.lms_borrower_codes b on b.id = l.borrower_code_id
  where p_asset_id is null or u.asset_id = p_asset_id;
  return result;
end; $$;

create or replace function private.lms_checkout(p_asset_id text, p_student_id text, p_category text)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ declare selected_asset public.lms_assets%rowtype; code_uuid uuid; usage_uuid uuid; code_value text; begin
  -- p_student_id carries the borrower code (see the header of this migration).
  code_value := upper(btrim(p_student_id));
  if code_value is null or code_value !~ '^[A-Z0-9]{6}$' then raise exception using errcode = '22023', message = 'Borrower code must be 6 letters or digits.'; end if;
  if p_category is null or p_category not in ('Instructional', 'Thesis/Research', 'Others') then raise exception using errcode = '22023', message = 'Choose a valid usage category.'; end if;
  select * into selected_asset from public.lms_assets where id = p_asset_id and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'The selected asset could not be found.'; end if;
  if selected_asset.status <> 'Available' then raise exception using errcode = '23505', message = 'Only available assets can be checked out.'; end if;
  insert into private.lms_borrower_codes(borrower_code) values (code_value)
    on conflict (borrower_code) do update set borrower_code = excluded.borrower_code returning id into code_uuid;
  insert into public.lms_usage(asset_id, category, condition) values (p_asset_id, p_category, selected_asset.condition) returning id into usage_uuid;
  insert into private.lms_usage_borrowers(usage_id, borrower_code_id) values (usage_uuid, code_uuid);
  update public.lms_assets set status = 'In Use' where id = p_asset_id;
end; $$;
