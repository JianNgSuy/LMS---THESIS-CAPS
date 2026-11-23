# Laboratory Management System: backend operations

This document describes the connected application for CpE Laboratory **V313** and storage room **V302A**. It remains software-only. Select one laboratory room at a time in the top navigation.

## Using the laboratory browser

1. A technician signs in to unlock the browser. The temporary, authorized demonstration account is **username `technician`, password `technician`**. The client maps that username to the Supabase Auth email alias `technician@lms.invalid`; the password is verified by Supabase, not by frontend code. Provisioning the Auth user and its technician role is separate from the equipment seed.
2. Technician mode permits equipment management, calibration workflows, private Student ID linkage, and reports. Auditor mode is a read-only preview opened under the authenticated technician session; it does not create another account. Its history responses exclude Student IDs.
3. Switch to Student mode for borrowing and returns. This immediately clears the technician token, private history, open workflows, and report state. Students have no account. Choosing Technician or Auditor again prompts for technician credentials.
4. Students enter their **Student ID** at checkout and select a usage category to confirm. They leave their physical student ID with the technician as a laboratory procedure. The application does not add a separate physical-ID tracking or approval workflow.
5. Use **Close lab session** when the browser should stop accepting student transactions. It locks the interface, revokes the terminal capability on the server, and clears its cookie. If closure cannot be confirmed, the locked screen says **“Unable to close the server session. Retry closing it before leaving this browser.”** Use its retry button. A non-secret, tab-local pending-closure flag prevents a reload from reopening that tab after a failed closure.

The terminal capability lasts **eight hours**, subject to earlier revocation. Its raw token is in the `lms_terminal` HttpOnly, SameSite=Strict browser-session cookie; HTTPS deployments also set Secure. The database stores a hash, issuer, expiry, and revocation metadata. JavaScript does not read the cookie. Closing a browser is not a reliable substitute for closing the lab session because browsers can restore session cookies.

Technician credentials and JWTs are never persisted in localStorage or sessionStorage. The Supabase client uses memory-only sessions with automatic refresh disabled. Reloading an unlocked browser therefore opens **Student mode**, and technician access requires another sign-in. An expired or revoked technician session returns the application to Student mode and asks for authentication. An expired or revoked terminal locks every view. Responses from an earlier access context are discarded so delayed private data or authentication errors cannot reappear after switching modes.

## Borrowing rules from the technician review (Module 9, A-2 to A-5)

- **Equipment numbers:** each unit has a DLSU AMO serial number (required for new equipment) and a product serial number. The AMO number appears in the inventory, search and the report Unit column.
- **Due time:** only Instructional checkouts ask for the time the class ends. The equipment is due 15 minutes earlier, per the student handbook, and late Instructional checkouts appear on **Overdue & notices**. Thesis/Research and Others checkouts have no due time. Every checkout still needs the borrowing agreement.
- **Borrowing agreement:** the student must accept the liability statement before checkout. The acceptance time is stored with the checkout.
- **Condition:** students do not grade the condition. A returned unit waits under **Returns to inspect** until a technician records its condition and, if needed, a replacement or reimbursement status with notes. Students see the status and notes on **Overdue & notices**, without any Student ID.

## Technician accounts (A-1)

Each technician signs in with their own account. To add one:

1. Supabase dashboard → Authentication → Users → **Add user** → *Create new user*. Email: `<username>@lms.invalid` (for example `rignacio@lms.invalid`), a strong password, and **Auto Confirm User** ticked.
2. SQL editor: `insert into private.lms_user_roles(user_id) select id from auth.users where email = '<username>@lms.invalid';`
3. The technician signs in with the username only (`rignacio`).

To remove access, delete the user or its `private.lms_user_roles` row. Change the shared `technician` password once the individual accounts work.

## Records, privacy, and equipment photos

- Equipment, transactions, and categorized utilization hours are persisted in Supabase and are shared across connected browsers. There is no reset-demo control for the shared database.
- Student identities and their usage links live in separate private tables. Public/student history, auditor preview history, and accreditation exports exclude those identities. Technician history retains the internal JSON key `borrowerId` for compatibility; the visible label is **Student ID**.
- Deleting an available asset performs a **soft deletion**. Permanent usage history and the asset record remain; its ID and serial number stay reserved. Historical reports include removed equipment when it has returned usage in the selected period. Its equipment photo is removed on deletion.
- Photos start blank. Upload, change, or remove them through **Edit details** or **Add equipment**. Browser processing normalizes supported raster uploads to compact JPEGs while preserving aspect ratio. Fixed display frames use a centered cover fit. The current limit is 10 MB input, 40 megapixels decoded, and a normalized data URL of at most 500,000 characters.
- Photo data is stored separately in the RLS-protected `public.lms_asset_photos` SQL table. Catalog responses contain a versioned `/api/photos/<asset-id>?v=...` pointer. The server validates the terminal before returning image bytes with private/no-store caching. Saving an existing pointer keeps the photo; a new data URL replaces it; removing the photo clears it.

Reports use inclusive calendar-date boundaries in **Asia/Manila**. Preview, CSV, and PDF contain exactly **Unit**, **Date Purchased**, **Hours Utilized**, **Remarks**, and **Condition**. Hours include the total and Instructional / Thesis/Research / Others breakdown. CSV and PDF files are generated by the Node API. Term presets are reference dates; use the official term's custom range when needed.

## API map

All routes are same-origin under `/api`. Mutation requests are checked against the browser Origin. `T` means a valid terminal cookie; `J` means a valid technician JWT and database technician role. Client-supplied role labels do not authorize requests.

| Method and route | Access | Purpose |
| --- | --- | --- |
| `GET /session` | Optional T | Return `{unlocked, expiresAt?}`. |
| `POST /session` | J | Revoke the prior terminal, open a new eight-hour capability, and set its cookie. |
| `DELETE /session` | Optional T | Revoke/clear the terminal; safe to retry. |
| `GET /assets` | T | Active equipment catalog for both rooms. |
| `GET /history?assetId=...` | T | Identity-free history; asset filter is optional. |
| `GET /history?private=1&assetId=...` | T + J | Technician history with private Student ID linkage. |
| `POST /checkout` | T | Record `{assetId, studentId, category, classEndsAt, acknowledged: true}` atomically. The due time is `classEndsAt` minus 15 minutes. |
| `POST /return` | T | Record `{assetId, hours, remarks}` and complete the active checkout. The return waits for a technician inspection. |
| `POST /return` with `condition` | T + J | Technician return that records the condition and inspects it in one step. |
| `POST /inspect` | T + J | Record `{usageId, condition, liability, notes}` for a returned checkout. `liability` is None, Replacement required, Reimbursement required or Settled. |
| `POST /assets` | T + J | Save `{asset}` and keep/replace/remove its photo. |
| `DELETE /assets?assetId=...` | T + J | Soft-delete an available asset. |
| `POST /calibration/send` | T + J | Record `{assetId, transitStart, estimatedReturn}`. |
| `POST /calibration/complete` | T + J | Record `{assetId, calibrationDate}` and make the unit available. |
| `GET /reports?from=...&to=...&room=...` | T + J | Five-column report preview. |
| `GET /reports?...&format=csv` or `pdf` | T + J | Download the server-generated report. |
| `GET /photos/<encoded-asset-id>?v=...` | T | Return one equipment photo, or 404 if absent. |

JSON errors contain `{error, code?}`. `TERMINAL_LOCKED` locks the application; `TECHNICIAN_REQUIRED` requests reauthentication. Validation/conflict errors remain visible in the relevant form. Successful mutations return `{ok: true}`. The backend checks Supabase Auth and the corresponding `auth.sessions` record, so revoked technician sessions lose database privileges without waiting for JWT expiry. Student terminal access remains independent until its capability expires or is closed.

## Running and verifying locally

Use Node.js 24 and the package-manager version recorded in [package.json](../package.json). From the repository directory:

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env.local
```

Fill in the four values documented in [.env.example](../.env.example):

| Variable | Used by |
| --- | --- |
| `VITE_SUPABASE_URL` | Browser technician authentication. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Browser Supabase publishable key. |
| `SUPABASE_URL` | Node API database connection. |
| `SUPABASE_PUBLISHABLE_KEY` | Node API; caller JWT/terminal capability determines access. |

Use the intended project URL and publishable key for both pairs. No admin/service-role key belongs in a `VITE_` variable. `.env.local` is ignored by Git. Complete the reviewed database setup and technician provisioning before signing in.

```powershell
pnpm dev
pnpm test
pnpm build
```

The Vite development server serves the React application and forwards same-origin `/api/` requests to the Node handler through the local API plugin. A static frontend preview alone does not provide the API. The deployment routing is defined in [vercel.json](../vercel.json).

The frontend service tests cover privacy projection, generation guards for delayed responses/errors, technician expiry, failed terminal closure, photo-pointer edits, and authenticated downloads. Database verification is separate; run the reviewed integration SQL as documented below.

## Backtracking and deployment records

- [Initial backend migration](../supabase/migrations/20261015084505_lms_backend.sql): tables, access policies, terminal capabilities, atomic workflows, and reporting functions.
- [Optional development seed](../supabase/seed.sql): the original synthetic inventory and usage; refuses to overwrite existing inventory and creates no Auth accounts.
- [Database integration checks](../supabase/tests/integration.sql): transactional verification of grants, privacy, sessions, workflows, reports, and photos.
- [Database deployment and rollback notes](../supabase/README.md#verification-and-rollback): preserve existing data, review before applying migrations, and restore an earlier application deployment when needed. There is no destructive automatic down migration.
- [Frontend API/auth boundary](../src/lib/service.ts), [Node route handler](../api/index.ts), and [database adapter](../server/database.ts): trace each UI action to its authorization and database call.

Record the reviewed Git commit, target Supabase project, applied migration, and Vercel deployment together when deploying. Reverting application code does not erase or automatically reverse persisted database records. Keep the optional development seed out of an operating laboratory database.

## Diagnostics (Module 9)

| Diagnostic | Where to read it | What it tells you |
| --- | --- | --- |
| Status light | Bottom status bar on every page (all roles) | Green **System Online · N ms · commit**: API and database answered the health check. Red **System Fault · CODE**: the first failed check and its code. Re-checked every 60 s and when the browser goes online/offline. |
| Sign-in status line | Under the sign-in card | Tells a wrong password apart from a server fault before anyone signs in. |
| `GET /api/health` | Browser address bar or `curl`; no sign-in needed | `{status, requestId, version{app, commit, branch, deployment, environment, region, node}, checks[]}`. `config` checks the two Supabase variables; `database` calls `lms_terminal_status` with a dummy token and passes only when the database refuses it with `TERMINAL_LOCKED`. HTTP 200 when all pass, 503 otherwise. Returns no data and no keys. |
| Error code + reference | End of every error message, e.g. `(Code DB_UNAVAILABLE · Ref req_1a2b3c4d5e)` | `code` is in every JSON error body; `requestId` is in the body and the `X-Request-Id` header. |
| Diagnostics page | Technician view → **Diagnostics** | Health checks with timings, version, the last 25 errors this browser saw (time, route, HTTP status, code, reference), the error-code guide, and **Copy diagnostic report** (JSON for a support ticket). It stays available when records fail to load. |
| Server log line | Vercel → Project → Logs, search the reference | One JSON line per API request: `{t, level, svc:"lms-api", requestId, method, route, status, ms, code, dbCode, vercelId}`. `dbCode` is the PostgreSQL SQLSTATE or PostgREST code. 4xx log as warn, 5xx as error. |
| Database job watchdog | Supabase SQL: `select * from cron.job_run_details order by start_time desc limit 5` | Whether the daily `lms-daily-lifecycle-check` ran and succeeded. |

Error codes: `NETWORK`, `TIMEOUT` (browser only); `TERMINAL_LOCKED`, `TECHNICIAN_REQUIRED`, `BAD_ORIGIN`, `VALIDATION`, `INVALID_JSON`, `UNSUPPORTED_MEDIA`, `PAYLOAD_TOO_LARGE`, `NOT_FOUND`, `CONFLICT`, `METHOD_NOT_ALLOWED`, `CONFIG_MISSING`, `DB_UNAVAILABLE`, `DB_ERROR`, `INTERNAL`. Meanings and actions are in [server/diagnostics.ts](../server/diagnostics.ts) and on the Diagnostics page.

## Rollback and first response (Module 9)

1. Read the code on the status light or message, then open Diagnostics → Run checks; the first FAIL row names the layer.
2. Deploy-related fault (CONFIG_MISSING, INTERNAL on every page): Vercel → Deployments → previous READY production deployment → Instant Rollback, then fix and redeploy.
3. Database fault (DB_UNAVAILABLE): check that the Supabase project is not paused and restore it. DB_ERROR: search the Ref in Vercel Logs and read `dbCode` (PGRST202 = function missing → re-apply the migration).
4. Verify: `/api/health` returns `ok`, the status light shows the expected commit, and one checkout + return succeeds.

Production deployments are only built for commits authored by a member of the Vercel team; merge under the owner's GitHub account.
