import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

/**
 * Error codes returned in every JSON error body as `code`. The same table is shown on the
 * Diagnostics page so a technician can read a code without opening the source.
 */
export const ERROR_CODES = {
  TERMINAL_LOCKED: { status: 401, meaning: 'The lab terminal is locked or its 8-hour session expired.', action: 'A technician signs in to unlock the terminal.' },
  TECHNICIAN_REQUIRED: { status: '401/403', meaning: 'The action needs a signed-in technician, or the sign-in expired.', action: 'Sign in again as technician.' },
  BAD_ORIGIN: { status: 403, meaning: 'The request did not come from the laboratory website (Origin check).', action: 'Open the action from the app, not another site or tool.' },
  VALIDATION: { status: 400, meaning: 'A field value was missing or out of range.', action: 'Correct the field named in the message.' },
  INVALID_JSON: { status: 400, meaning: 'The request body was not valid JSON.', action: 'Reload the page; report if it repeats.' },
  UNSUPPORTED_MEDIA: { status: 415, meaning: 'The request was not sent as JSON.', action: 'Reload the page; report if it repeats.' },
  PAYLOAD_TOO_LARGE: { status: 413, meaning: 'The request or photo is larger than 750 kB.', action: 'Choose a smaller photo.' },
  NOT_FOUND: { status: 404, meaning: 'The equipment, checkout, photo or route does not exist.', action: 'Refresh the list; the item may have been removed.' },
  CONFLICT: { status: 409, meaning: 'Duplicate asset ID or serial, or the asset already has an active checkout.', action: 'Refresh the list and check the asset status.' },
  METHOD_NOT_ALLOWED: { status: 405, meaning: 'The HTTP method is not supported on this route.', action: 'Developer issue; report it with the reference.' },
  CONFIG_MISSING: { status: 503, meaning: 'SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is not set on the server.', action: 'Set the Vercel environment variables and redeploy.' },
  DB_UNAVAILABLE: { status: 503, meaning: 'The API could not reach the Supabase database.', action: 'Check Supabase project status; retry when it is healthy.' },
  DB_ERROR: { status: 500, meaning: 'The database rejected the call for an unexpected reason (e.g. missing function or grant).', action: 'Look up the reference in the Vercel logs to see the SQLSTATE.' },
  INTERNAL: { status: 500, meaning: 'Unexpected server error.', action: 'Look up the reference in the Vercel logs.' },
} as const
export type ErrorCode = keyof typeof ERROR_CODES

export function codeForStatus(status: number): ErrorCode {
  return status === 400 ? 'VALIDATION' : status === 404 ? 'NOT_FOUND' : status === 405 ? 'METHOD_NOT_ALLOWED' : status === 409 ? 'CONFLICT'
    : status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 415 ? 'UNSUPPORTED_MEDIA' : status === 503 ? 'DB_UNAVAILABLE' : 'INTERNAL'
}

/** Short random reference shown to users and written to every log line. */
export function newRequestId() { return `req_${randomBytes(5).toString('hex')}` }

export type LogEntry = { requestId: string; method: string; route: string; status: number; ms: number; code?: string; dbCode?: string; vercelId?: string }
/** One JSON line per request: searchable in Vercel runtime logs by requestId, code or status. */
export function logRequest(entry: LogEntry) {
  const line = JSON.stringify({ t: new Date().toISOString(), level: entry.status >= 500 ? 'error' : entry.status >= 400 ? 'warn' : 'info', svc: 'lms-api', ...entry })
  if (entry.status >= 500) console.error(line); else if (entry.status >= 400) console.warn(line); else console.log(line)
}

export function versionInfo(req?: IncomingMessage) {
  return {
    app: process.env.npm_package_version ?? '1.0.0',
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'local',
    branch: process.env.VERCEL_GIT_COMMIT_REF ?? 'local',
    deployment: process.env.VERCEL_DEPLOYMENT_ID ?? 'local',
    environment: process.env.VERCEL_ENV ?? 'development',
    region: process.env.VERCEL_REGION ?? (req?.headers['x-vercel-id'] as string | undefined)?.split(':')[0] ?? 'local',
    node: process.version,
  }
}
