-- Class end time only for Instructional checkouts (technician follow-up, 23 Nov).
-- Thesis/Research and Others checkouts no longer need a due time; the borrowing agreement is still
-- required for every checkout. Relaxes a check only, so it is safe to apply before the app update.
create or replace function private.lms_checkout(p_asset_id text, p_student_id text, p_category text, p_due_at timestamptz, p_acknowledged boolean)
returns void language plpgsql volatile security invoker set search_path = ''
as $$ begin
  if p_acknowledged is distinct from true then raise exception using errcode = '22023', message = 'Read and accept the borrowing agreement before checkout.'; end if;
  if p_category = 'Instructional' and p_due_at is null then raise exception using errcode = '22023', message = 'Enter the time your class ends.'; end if;
  if p_due_at is not null and p_due_at <= clock_timestamp() then raise exception using errcode = '22023', message = 'Equipment is due 15 minutes before your class ends. Choose a class end time at least 15 minutes from now.'; end if;
  if p_due_at > clock_timestamp() + interval '14 days' then raise exception using errcode = '22023', message = 'The due time must be within 14 days.'; end if;
  perform private.lms_checkout(p_asset_id, p_student_id, p_category);
  update public.lms_usage set due_at = p_due_at, liability_acknowledged_at = clock_timestamp() where asset_id = p_asset_id and returned_at is null;
end; $$;
