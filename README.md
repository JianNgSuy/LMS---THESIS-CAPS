# AMS---THESIS-CAPS

Web-Based Laboratory Equipment Management System with Usage Logging, Calibration Tracking, and Role-Based Privacy

Laboratory Management System for De La Salle University's Computer Engineering laboratories: **V313**. The application manages serialized laboratory equipment, borrowing, utilization, calibration, and accreditation reports. It is a software-only implementation.

## Application and architecture

**React + TypeScript → Node API on Vercel → Supabase PostgreSQL.** The frontend uses Vite, Tailwind CSS, Lucide React, and shadcn/ui. Technicians authenticate through Supabase Auth. The Node API verifies technician identity and laboratory terminal access, then calls database functions with the caller's permissions. Database role checks, RLS, constrained RPC functions, and atomic transactions enforce access and workflow rules.

The implementation is grounded in the group's SRS and architecture decisions, with the approved V302A room, equipment photos, and urgency panel revisions. The current visual layout remains provisional until the team's wireframe is supplied.

The connected application supports:

- Responsive equipment cards/tables, search, filters, and technician equipment management.
- One selected room at a time, scoping inventory, counts, maintenance, urgent items, and reports. Technicians assign the room in Add/Edit details.
- Blank photo frames and technician upload/change/remove actions. Photos preserve their proportions during normalization and fill the frame with a centered cover fit.
- A collapsible corner panel for overdue calibration returns, repair needs, and calibration-due equipment awaiting servicing. Borrowing deadlines are outside the current scope.
- Three-action checkout: select Quick checkout, enter the six-character **borrower code** from the borrowing form in the autofocused field, and select a usage category to confirm. Enter confirms Instructional use.
- Returns with categorized hours, physical condition, remarks, and permanent usage history. Recorded hours cannot exceed the time since checkout plus a 0.25 h allowance; the return form shows the limit.
- Calendar-based three-year calibration/five-year replacement flags, calibration transit dates, expected-return countdowns, and calibration completion.
- SQL-aggregated utilization reports with exactly **Unit**, **Date Purchased**, **Hours Utilized**, **Remarks**, and **Condition**. Node generates CSV with `csv-stringify` and PDF with `pdfmake`.

Operational records and equipment photos persist in Supabase and are shared across connected browsers. The optional development seed contains **10 synthetic serialized instruments**, 30 returned usage records, and two active checkouts. Equipment begins without photos. The application has no reset control for the shared database.

## Technician and student access

A technician must sign in before the browser can access equipment or accept student transactions. Technician accounts are provisioned in Supabase Auth (see the [database deployment notes](supabase/README.md)). A username without `@` signs in as `username@lms.invalid`; a full email address is used as entered. Credentials are never shown in the app or stored in this repository.

Supabase verifies the password; frontend code does not compare it against a hardcoded credential. The Auth account must also have the separately provisioned database technician role. The equipment seed does not create accounts.

Signing in opens an **eight-hour laboratory terminal** through an HttpOnly, SameSite=Strict browser-session cookie, with Secure enabled on HTTPS. Students have no account. Switching to Student mode clears the memory-only technician JWT, private history, dialogs, and report state. Returning to Technician or Auditor prompts for credentials. Auditor is a read-only compliance preview under technician authentication, with identity-free history.

Reloading an unlocked browser opens Student mode because technician tokens are not persisted. **Close lab session** revokes terminal access and locks every view. A failed closure keeps the tab locked and provides a retry action. Browser closure alone is not a guaranteed logout because browsers can restore session cookies.

No student ID is asked for or stored anywhere, including technician history. Checkout records only a six-character borrower code (letters or digits, e.g. `K7Q2MX`) taken from the paper borrowing form. Codes are stored separately from public utilization records and are visible only in technician history; student/auditor responses and reports exclude them.

## Run locally

Use **Node.js 24** and the pnpm version recorded in [package.json](package.json). Install the locked dependencies, copy the configuration template, and fill in the intended Supabase project values:

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env.local
```

The four variables in [.env.example](.env.example) are:

```dotenv
VITE_SUPABASE_URL=
VITE_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_URL=
SUPABASE_PUBLISHABLE_KEY=
```

Use the same project URL and publishable key for the browser and Node pairs. Normal application operation requires no admin or service-role secret. Never place an admin secret in a `VITE_` variable. Local environment files are ignored by Git.

Apply the reviewed database migration and provision the technician account/role using the [database deployment notes](supabase/README.md). Use the optional seed only for an empty development inventory. Then run:

```powershell
pnpm dev
pnpm test
pnpm build
```

Open the Local URL printed by Vite. **`pnpm dev` serves both the frontend and the same-origin `/api/` handler** through the development API plugin. `pnpm preview` previews static build output and does not provide the Node API by itself.

## Data behavior and verification

Deleting an available asset soft-deletes its inventory entry. Permanent usage history remains, and the asset ID and serial stay reserved. Historical reports include removed equipment when it has returned usage within the selected period. Equipment photos live separately in an RLS-protected SQL table; catalog responses contain server-gated photo URLs. Uploads are normalized to compact JPEGs and remain in the database after reload or use from another connected device.

Reports use inclusive return-date boundaries in **Asia/Manila**. Academic-term presets use a labeled reference calendar; use Custom date range for official institutional dates. Lifecycle checks use calendar-year anniversaries, including February 29 → February 28 in non-leap years.

Current backend verification status:

- TypeScript compilation and production build pass.
- **87 automated tests pass**, covering domain workflows, privacy, photo handling, session guards, endpoint contracts, report generation, and urgency behavior.
- Transactional database integration SQL passes, including permissions, terminal capabilities, borrower-code separation, workflows, reports, photos, and revoked technician sessions.
- Live browser verification passes for technician sign-in, student checkout/return, private-history separation, technician reauthentication, and a real PDF download. Live HTTP checks pass for persisted records/photos/calibration, report totals, revoked JWTs, terminal closure, and 50 simultaneous requests for one asset (one checkout accepted, 49 rejected as conflicts). CSV/PDF responses in that local connected run took 586/935 ms; these are observations, not a production guarantee.

These checks do not certify human task time, a 50-user concurrency target, or production uptime. Test those acceptance targets in the intended laboratory environment.

## Vercel deployment and backtracking

The Vercel project is `v313-asset-manager` in the authorized CAPSSIS team. [vercel.json](vercel.json) configures the Vite frontend, the Node handler, same-origin API routing, and the `hnd1` region. Use `pnpm run build`, output directory `dist`, `pnpm install --frozen-lockfile`, and Node.js 24. The four public project-configuration variables above are configured for the Vercel development, preview, and production targets; values are not committed to this repository.

Keep the reviewed Git commit, Vercel deployment, Supabase project, and applied migration together in the deployment record. Revert an application change by restoring an earlier deployment. Database changes are tracked in migrations and should be corrected forward after diagnosis; reverting frontend code does not erase or automatically reverse persisted records. No destructive automatic down migration is provided.

For complete operating instructions and traceable implementation links, see:

- [Backend operations, API map, sessions, and local setup](docs/backend-operations.md).
- [Database migration, optional seed, integration checks, and rollback guidance](supabase/README.md).
- [Frontend service boundary](src/lib/service.ts), [Node API handler](api/index.ts), and [database access adapter](server/database.ts).


## Room tracking and workbench interface

The interface now includes a compact dark workbench and a Room tracking view. See [RTLS integration](docs/rtls-integration.md) for example room layouts, manual shelf slots, isolated simulation, the proposed gateway packet contract, and live-feed authorization.
