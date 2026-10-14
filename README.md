# AMS---THESIS-CAPS

Asset Management System for De La Salle University CpE Laboratory V313.

## Delivered frontend

React + TypeScript, Tailwind CSS, Lucide React and shadcn/ui (Radix) components, built with Vite. This is the frontend demo explicitly selected for this task. It contains 10 synthetic serialized instruments and supports:

- Student/Researcher, Technician/Admin and read-only Auditor views.
- Search, filters, responsive inventory cards/tables, and technician asset CRUD.
- Three-action checkout: select Quick checkout, enter Borrower ID in the autofocused field, then choose a category button which confirms checkout. Enter submits Instructional use. No extra submit click is required.
- Returns with categorized hours, condition and remarks, and retained history.
- Calendar-based three-year calibration/five-year replacement flags, calibration transit dates, expected-return countdown and completed calibration.
- Date-range and sample academic-term reports with exactly Unit, Date Purchased, Hours Utilized, Remarks, Condition; real CSV download and print/Save as PDF.

## Run locally

Use Node.js 24 and pnpm 11 or later. The lockfile pins installed versions.

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm test
pnpm build
pnpm preview
```

Open the Local URL printed by Vite. Browser state persists for the current tab session. Reset demo data restores all ten fixtures. No credentials or environment variables are needed for this demo.

## Architecture boundary

Grounded in the supplied `CPECAPS_SRS_Group4.docx` and `Architecture_Decisions_Group4.md` dated October 13, 2026. The user's explicit frontend-demo choice overrides implementing ADR backend services during this task. `src/lib/mock-service.ts` is the replaceable asynchronous data interface. UI components request data through it; there is no direct Supabase database or Realtime connection.

For the later production backend, preserve React -> Node API on Vercel -> Supabase PostgreSQL. React signs in through Supabase Auth, Node verifies JWT and role, user-scoped queries retain RLS, and service-role secrets stay server-side. The five-column report aggregation and CSV/pdfmake generation belong to that Node API. The frontend print flow is the requested mock-mode alternative, not an implementation of AD-6 server-generated PDF.

## Privacy and limitations

The role switcher is a demonstration control, not authentication. Only synthetic Borrower IDs should be entered. Public/student/auditor usage responses are projected through an explicit allowlist with no borrowerId field. Identities are separate from public records, and role changes immediately clear private view state. No identities are placed in utilization exports.

All browser demo data and code can be inspected through developer tools. These frontend checks do not provide real access security. Real authorization, RLS, persistent multi-user storage, backup jobs and 3NF database design require the ADR backend. Cloud availability, 50-concurrent performance, human task time and production 99.9% uptime are not certified by the demo.

Term presets are a labeled sample calendar (Sep-Dec, Jan-Apr, May-Aug for AY 2026-2027). Use Custom date range for official institutional dates. Hours are included by the inclusive return date. Lifecycle dates use local calendar anniversaries; February 29 anniversaries use February 28 in non-leap years. Deleted asset IDs with retained histories cannot be reused by a different instrument.

## Verification

- TypeScript production compilation and Vite build.
- 12 domain/service tests: boundary dates, report periods/CSV format, role projection and denials, status transitions, invalid input, retained-history ID protection.
- Browser checks: three-action checkout, technician-only borrower linkage, student return, mandatory calibration dates and completed calibration, auditor five-column CSV download, add/edit/delete/reset. No browser console errors were captured.
- Responsive inspection at desktop, 768-pixel tablet and 390-pixel mobile widths. Chromium-based preview checked; Firefox/Edge-specific runs have not been performed.

## Deploy to Vercel

Select the authorized CAPSSIS team, project `v313-asset-manager`, framework Vite, build `pnpm run build`, output `dist`, install `pnpm install --frozen-lockfile`, Node 24. Publish a preview for review. No backend credentials should be added to this frontend demo.
