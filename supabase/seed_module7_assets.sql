-- Module 7: add ten more serialized instruments to the inventory.
-- Additive only: existing equipment, usage history and photos are not touched.
-- Any row whose asset ID or serial number already exists is skipped, so the file is safe to run twice.
-- Run in the Supabase SQL editor as the project owner, or add the same items in the app with Add equipment.
-- Replace the serial numbers with the ones printed on the physical units if these items are being registered for real.
insert into public.lms_assets(id, name, model, manufacturer, serial, room, purchased_on, last_calibrated_on, status, condition, remarks)
values
  ('V313-DMM-011', 'Digital Multimeter', '87V', 'Fluke', 'FL87V-49021137', 'V313', date '2024-06-14', date '2025-07-02', 'Available', 'Serviceable / Good', 'Received and inspected. Test leads and fuse verified.'),
  ('V313-DMM-012', 'Benchtop Digital Multimeter', '34465A', 'Keysight', 'MY57510823', 'V313', date '2023-08-21', date '2025-08-18', 'Available', 'Serviceable / Good', 'Self-test passed. Front and rear inputs checked.'),
  ('V313-LCR-013', 'Handheld LCR Meter', 'U1733C', 'Keysight', 'MY56240117', 'V313', date '2024-01-09', date '2025-01-15', 'Available', 'Serviceable / Good', 'Open and short compensation performed.'),
  ('V313-MSO-014', 'Mixed Signal Oscilloscope', 'MSO5074', 'Rigol', 'MS5A231203466', 'V313', date '2023-11-27', date '2025-03-11', 'Available', 'Serviceable / Good', 'Four analog and sixteen digital channels verified.'),
  ('V313-AWG-015', 'Arbitrary Waveform Generator', 'SDG2042X', 'Siglent', 'SDG2XCAQ5R0412', 'V313', date '2024-02-19', date '2025-02-24', 'Available', 'Serviceable / Good', 'Both outputs verified into 50 ohm load.'),
  ('V313-VNA-016', 'Vector Network Analyzer', 'SVA1015X', 'Siglent', 'SVA1XEAX5R0088', 'V313', date '2022-09-05', date '2023-09-12', 'Available', 'Serviceable / Good', 'Calibration kit stored with unit.'),
  ('V302A-LOD-017', 'Programmable DC Electronic Load', 'DL3021', 'Rigol', 'DL3A222900314', 'V302A', date '2023-05-30', date '2025-06-03', 'Available', 'Serviceable / Good', 'Constant current and constant voltage modes checked.'),
  ('V302A-PSU-018', 'Triple-Output DC Power Supply', 'SPD3303X-E', 'Siglent', 'SPD3EEEX6R2107', 'V302A', date '2024-07-22', date '2025-07-28', 'Available', 'Serviceable / Good', 'All three channels within tolerance.'),
  ('V302A-OSC-019', 'Handheld Oscilloscope', '123B', 'Fluke', 'FL123B-38862204', 'V302A', date '2021-10-11', date '2023-10-20', 'Available', 'Minor Wear', 'Holster shows cosmetic wear; battery holds full charge.'),
  ('V302A-SLD-020', 'Digital Soldering Station', 'FX-888D', 'Hakko', 'HK888D-21640972', 'V302A', date '2024-03-04', date '2025-03-06', 'Available', 'Serviceable / Good', 'Tip temperature checked with thermometer.')
on conflict do nothing;
