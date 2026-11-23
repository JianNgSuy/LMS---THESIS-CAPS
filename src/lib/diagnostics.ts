/** Client-side copy of the server error-code table (server/diagnostics.ts) plus the two browser-only codes. */
export const ERROR_CODE_GUIDE: { code: string; where: string; meaning: string; action: string }[] = [
  { code: 'NETWORK', where: 'Browser', meaning: 'The browser could not reach the API (offline, Wi-Fi, DNS or firewall).', action: 'Check the network cable/Wi-Fi, then retry. The change may already be saved; check the asset status.' },
  { code: 'TIMEOUT', where: 'Browser', meaning: 'The API did not answer within 15 s.', action: 'Retry once. If it repeats, open Diagnostics and run the checks.' },
  { code: 'TERMINAL_LOCKED', where: 'API', meaning: 'The lab terminal is locked or its 8-hour session expired.', action: 'A technician signs in to unlock the terminal.' },
  { code: 'TECHNICIAN_REQUIRED', where: 'API', meaning: 'The action needs a signed-in technician, or the sign-in expired.', action: 'Sign in again as technician.' },
  { code: 'BAD_ORIGIN', where: 'API', meaning: 'The request did not come from the laboratory website.', action: 'Open the action from the app, not another site or tool.' },
  { code: 'VALIDATION', where: 'API / DB', meaning: 'A field value was missing or out of range.', action: 'Correct the field named in the message.' },
  { code: 'INVALID_JSON', where: 'API', meaning: 'The request body was not valid JSON.', action: 'Reload the page; report it with the reference if it repeats.' },
  { code: 'UNSUPPORTED_MEDIA', where: 'API', meaning: 'The request was not sent as JSON.', action: 'Reload the page; report it if it repeats.' },
  { code: 'PAYLOAD_TOO_LARGE', where: 'API', meaning: 'The request or photo is larger than 750 kB.', action: 'Choose a smaller photo.' },
  { code: 'NOT_FOUND', where: 'API / DB', meaning: 'The equipment, checkout, photo or route does not exist.', action: 'Refresh the list; the item may have been removed.' },
  { code: 'CONFLICT', where: 'DB', meaning: 'Duplicate asset ID or serial, or the asset already has an active checkout.', action: 'Refresh and check the asset status.' },
  { code: 'METHOD_NOT_ALLOWED', where: 'API', meaning: 'The HTTP method is not supported on this route.', action: 'Developer issue; report it with the reference.' },
  { code: 'CONFIG_MISSING', where: 'API', meaning: 'Supabase URL or publishable key is not set on the server.', action: 'Set the Vercel environment variables and redeploy.' },
  { code: 'DB_UNAVAILABLE', where: 'API → DB', meaning: 'The API could not reach the Supabase database.', action: 'Check the Supabase project status (paused or outage); retry when healthy.' },
  { code: 'DB_ERROR', where: 'DB', meaning: 'The database rejected the call unexpectedly (missing function or grant).', action: 'Search the Vercel logs for the reference to read the SQLSTATE.' },
  { code: 'INTERNAL', where: 'API', meaning: 'Unexpected server error.', action: 'Search the Vercel logs for the reference.' },
]
