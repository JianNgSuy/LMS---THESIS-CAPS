import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { IncomingMessage } from 'node:http'
import { ApiError } from './http.js'
export function database(token?: string): SupabaseClient {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new ApiError(503, 'The laboratory connection has not been configured yet.', 'CONFIG_MISSING')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { headers: token ? { Authorization: `Bearer ${token}` } : {} } })
}
export async function rpc<T = unknown>(client: SupabaseClient, name: string, parameters: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await client.rpc(name, parameters)
  if (error) {
    if (error.code === '28000') throw new ApiError(401, 'This lab session is locked or has expired. Ask a technician to sign in.', 'TERMINAL_LOCKED')
    if (error.code === '42501') throw new ApiError(403, 'Technician access is required for this action.', 'TECHNICIAN_REQUIRED')
    if (error.code === '23505') throw new ApiError(409, 'That asset ID, serial number or active checkout already exists.', 'CONFLICT', error.code)
    if (error.code === 'P0002') throw new ApiError(404, 'The selected equipment or active checkout could not be found.', 'NOT_FOUND', error.code)
    if (['P0001', '22023', '22007', '23514'].includes(error.code)) throw new ApiError(400, error.code === '23514' ? 'The record contains invalid equipment or transaction details.' : error.message, 'VALIDATION', error.code)
    // supabase-js reports a network failure (DNS, TLS, refused, paused project) as an error with no SQLSTATE.
    if (!error.code) throw new ApiError(503, 'The laboratory database cannot be reached right now. Please try again shortly.', 'DB_UNAVAILABLE', 'NETWORK')
    throw new ApiError(500, 'The laboratory record could not be processed. Please try again.', 'DB_ERROR', error.code)
  }
  return data as T
}
export async function technician(req: IncomingMessage): Promise<SupabaseClient> {
  const match = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '')
  if (!match) throw new ApiError(401, 'Sign in as a technician to continue.', 'TECHNICIAN_REQUIRED')
  // Vercel's function type check resolves auth-js types differently from our build and loses
  // getUser from SupabaseAuthClient (TS2339), so call it through a minimal typed view.
  type UserCheck = { getUser(jwt: string): Promise<{ data: { user: unknown }, error: unknown }> }
  const client = database(match[1]), { data, error } = await (client.auth as unknown as UserCheck).getUser(match[1])
  if (error || !data.user) throw new ApiError(401, 'Your technician sign-in expired. Please sign in again.', 'TECHNICIAN_REQUIRED')
  if (!await rpc<boolean>(client, 'lms_is_technician')) throw new ApiError(403, 'This account does not have technician access.', 'TECHNICIAN_REQUIRED')
  return client
}
