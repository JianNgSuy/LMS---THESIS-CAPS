# LMS database deployment notes

The initial migration was created with Supabase CLI 2.121.0 and applied through Supabase MCP to project `zqvfxfqzzoazvzgkqxio` on October 15, 2026. The verified remote migration version is `20261015084505`, name `lms_backend`; the local filename `migrations/20261015084505_lms_backend.sql` matches that recorded version. MCP assigned the application version, so it differs from the original CLI draft timestamp. The remote stored SQL and local source have the same whitespace-normalized checksum. Do not reapply this initial migration to that project.

For a different empty project, apply the reviewed migration once. It creates the two approved rooms and empty operational tables; synthetic equipment is deliberately separate in `seed.sql`.

## Access model

- Only technicians use Supabase Auth. An authorized user's UUID must be inserted into `private.lms_user_roles` by the project owner after the account is created. User-controlled metadata never grants roles.
- Every technician role check also verifies the JWT `session_id` against `auth.sessions`. Signing out invalidates those privileges immediately rather than waiting for JWT expiry.
- A technician opens an eight-hour terminal capability. Its raw 256-bit random token is returned once to the Node API, which stores it in a Secure, HttpOnly, SameSite browser-session cookie. The database retains only SHA-256, expiry, issuer and revocation metadata. Students do not receive Supabase accounts or technician JWTs.
- Anonymous terminals receive no table privileges. Gated private SECURITY DEFINER bodies validate the terminal capability on every call and return only explicit identity-free shapes. Public RPC wrappers remain SECURITY INVOKER. Technician reads retain RLS under the user's JWT; authenticated users receive no direct table-write grants.
- This is a narrow amendment to ADR AD-2/AD-3 for the subsequently approved anonymous student terminal: anonymous calls have no user JWT, so capability-checked private functions perform only the approved student operations. Technician writes also use private functions with an active-session/technician assertion, preserving atomic state transitions and preventing direct Data API writes from bypassing them. These functions intentionally have owner privileges; fixed empty search paths, explicit grants, identity projections and integration assertions bound that privilege. No service-role key is used by Node or browser.
- No student ID is collected or stored. Checkout stores only a six-character borrower code (`^[A-Z0-9]{6}$`), kept apart from utilization records. Technician history retains the existing `borrowerId` response key for frontend compatibility; its UI label is Borrower code. Migration `20261204120000_borrower_code_only.sql` permanently deletes any student IDs stored by earlier versions.
- Photos begin blank. A separate table stores compact validated JPEG, PNG or WebP data URLs; the upload UI normalizes photos to JPEG. Catalog responses contain only `/api/photos/<encoded-asset-id>?v=<version>` pointers. A gated single-photo request supplies the bytes to Node; the Node response must use private/no-store caching.

## RPC contracts

All mutation functions return void. Student-capable calls accept a terminal token; technician callers may send null because their verified JWT authorizes the request.

| RPC | Parameters | Result |
| --- | --- | --- |
| `lms_is_technician` | none | boolean |
| `lms_open_terminal` | none | `{token, expiresAt}` |
| `lms_terminal_status` | `p_terminal_token` | `{unlocked: true, expiresAt}` |
| `lms_close_terminal` | `p_terminal_token` | void |
| `lms_assets` | `p_terminal_token` | Asset array with computed lifecycle flags and photo pointers |
| `lms_history` | `p_terminal_token`, nullable `p_asset_id` | Identity-free usage array |
| `lms_technician_history` | nullable `p_asset_id` | Usage array with `borrowerId` |
| `lms_checkout` | `p_terminal_token`, `p_asset_id`, `p_student_id` (holds the borrower code; name kept for compatibility), `p_category` | void |
| `lms_return` | `p_terminal_token`, `p_asset_id`, `p_hours`, `p_condition`, `p_remarks` | void |
| `lms_save_asset` | `p_asset`, `p_photo_action` (`keep` / `replace` / `remove`), nullable `p_photo_data` | void |
| `lms_delete_asset` | `p_asset_id` | void |
| `lms_send_calibration` | `p_asset_id`, `p_transit_start`, `p_estimated_return` | void |
| `lms_complete_calibration` | `p_asset_id`, `p_calibration_date` | void |
| `lms_reports` | `p_from`, `p_to`, `p_room` | Exactly five-column report array |
| `lms_photo` | `p_terminal_token`, `p_asset_id` | Single image data URL or null |

Report boundaries are inclusive local calendar dates in Asia/Manila. Removed equipment retains its record and permanent history; it contributes to historical reports when it has returned usage inside the requested period. IDs and serials remain reserved after deletion.

## Verification and rollback

`tests/integration.sql` exercises the real database functions and grants inside a transaction. It creates temporary synthetic Auth user/session records without passwords, verifies terminal gating and privacy, checkout/return/calibration, room reports, photos, borrower-code retention and JWT-session revocation, then rolls everything back. Run it as the project database owner after applying the migration. It reports only assertion success, never borrower codes or terminal secrets. A failed assertion must be investigated before deployment.

`seed.sql` is an optional initial development seed containing the existing ten synthetic instruments, 30 returned sessions and two active sessions. It refuses to run against any existing inventory and never creates Auth accounts, technician roles or equipment photos. Its transaction rolls back on failure. Do not use reset/seed against a live laboratory project.

### Module 7 changes (12 November 2026)

- `migrations/20261112140000_return_hours_cap.sql` replaces only `private.lms_return`. A return may record at most the time since checkout plus 0.25 h; larger values fail with SQLSTATE 22023 and a message that states the limit. Signatures, grants and callers are unchanged. Applied and re-tested on the test project; apply it to production with `supabase db push` or the SQL editor.
- `seed_module7_assets.sql` adds ten more instruments (V313-DMM-011 to V302A-SLD-020). It only inserts, skips any ID or serial that already exists, and is safe to run twice on the live project.

Before migration application, take a project backup if there is pre-existing data. No destructive automatic down migration is included: dropping these tables would erase permanent utilization history. Roll back application changes by restoring the previous deployment; fix schema issues forward after diagnosis. For a disposable project only, the owner may recreate the project after preserving any data that matters.

## Daily lifecycle check

Catalog flags are computed from current Asia/Manila dates on every fetch, with PostgreSQL calendar-year arithmetic (including February 29 → February 28 in non-leap years). No stored alert snapshot can become stale.

The migration enables the available `pg_cron` extension and schedules `lms-daily-lifecycle-check` for `0 16 * * *` UTC (midnight Asia/Manila). The private task evaluates lifecycle counts and removes expired/revoked terminal sessions. To recreate the named schedule later, run as owner:

```sql
select cron.schedule(
  'lms-daily-lifecycle-check',
  '0 16 * * *',
  'select * from private.lms_daily_maintenance()'
);
```

The function has no execute grants for application roles. Check `cron.job` and `cron.job_run_details` for schedule/runs. Terminal expiry and lifecycle visibility work independently of cron availability.

## Applied verification and advisor findings

The root agent applied the migration and optional synthetic seed, assigned the technician role, and ran `tests/integration.sql` against the real project. All integration assertions passed and their temporary changes rolled back. A subsequent read-only check confirmed ten active assets, one technician role and one active daily schedule. Browser verification may temporarily add test usage records; cleanup and final fixture counts belong to that verification run.

Advisor findings were reviewed on October 15, 2026:

| Finding | Assessment | Follow-up |
| --- | --- | --- |
| INFO: RLS enabled, no policy on `private.lms_terminal_sessions` | Intentional default-deny table. Neither `anon` nor `authenticated` has table grants. Only narrow private capability functions access it; adding an allow policy would weaken this boundary. | Retain the denial and rerun integration assertions after changes. See [RLS behavior and grants](https://supabase.com/docs/guides/database/postgres/row-level-security). |
| WARN: Leaked-password protection disabled | Acknowledged for the user-selected temporary development credential. No password or Auth setting was changed to suppress this finding. | Before real operation, replace the temporary credential with a strong unique password; enable leaked-password protection when supported by the selected plan and approved by the project owner. Supabase currently provides it on Pro plans and above. See [Password security](https://supabase.com/docs/guides/auth/password-security). |
| INFO: Unused indexes | Expected in a newly seeded small database with little workload. Uniqueness and foreign-key-support indexes still protect integrity even when scan counters are low. | Reassess using representative usage and query plans; test any proposed removal in development. See [Unused-index advisor](https://supabase.com/docs/guides/observability/advisors?lint=0005_unused_index). |

These findings are documented rather than hidden with permissive policies, relaxed checks or unapproved account changes.
