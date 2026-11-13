-- Module 7 usability test: two assets per tester (P1, P2, P3).
--   *-BR-*  : borrow and return task (T1). Starts Available with a recent calibration, so no alerts.
--   *-MNT-* : maintenance task (T2). Starts Available but last calibrated over three years ago, so it shows Calibration Due.
-- Additive only: existing equipment and history are not touched. Rows whose asset ID or serial already exist are skipped.
-- Run in the Supabase SQL editor as the project owner. These are test fixtures, not real lab units.
-- After testing, delete them in the app (Equipment inventory > Delete) once they are Available again.
insert into public.lms_assets(id, name, model, manufacturer, serial, room, purchased_on, last_calibrated_on, status, condition, remarks)
values
  ('V313-UT1-BR-021',  'Tester 1 Borrow/Return Oscilloscope',     'TBS1052C', 'Tektronix', 'UT-P1-BR-0001',  'V313', date '2024-05-06', date '2025-05-12', 'Available', 'Serviceable / Good', 'Usability test asset for Tester 1, task T1 (borrow and return).'),
  ('V313-UT1-MNT-022', 'Tester 1 Maintenance Function Generator', 'AFG1022',  'Tektronix', 'UT-P1-MNT-0001', 'V313', date '2022-08-15', date '2022-09-20', 'Available', 'Serviceable / Good', 'Usability test asset for Tester 1, task T2 (calibration out and back).'),
  ('V313-UT2-BR-023',  'Tester 2 Borrow/Return Oscilloscope',     'TBS1052C', 'Tektronix', 'UT-P2-BR-0001',  'V313', date '2024-05-06', date '2025-05-12', 'Available', 'Serviceable / Good', 'Usability test asset for Tester 2, task T1 (borrow and return).'),
  ('V313-UT2-MNT-024', 'Tester 2 Maintenance Function Generator', 'AFG1022',  'Tektronix', 'UT-P2-MNT-0001', 'V313', date '2022-08-15', date '2022-09-20', 'Available', 'Serviceable / Good', 'Usability test asset for Tester 2, task T2 (calibration out and back).'),
  ('V313-UT3-BR-025',  'Tester 3 Borrow/Return Oscilloscope',     'TBS1052C', 'Tektronix', 'UT-P3-BR-0001',  'V313', date '2024-05-06', date '2025-05-12', 'Available', 'Serviceable / Good', 'Usability test asset for Tester 3, task T1 (borrow and return).'),
  ('V313-UT3-MNT-026', 'Tester 3 Maintenance Function Generator', 'AFG1022',  'Tektronix', 'UT-P3-MNT-0001', 'V313', date '2022-08-15', date '2022-09-20', 'Available', 'Serviceable / Good', 'Usability test asset for Tester 3, task T2 (calibration out and back).')
on conflict do nothing;
