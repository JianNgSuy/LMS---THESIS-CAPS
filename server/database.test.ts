import { describe, expect, it } from 'vitest'
import { database, rpc } from './database'
import type { SupabaseClient } from '@supabase/supabase-js'

const client = (error: { code: string; message: string } | null) => ({ rpc: async () => ({ data: null, error }) }) as unknown as SupabaseClient
const caught = (p: Promise<unknown>) => p.then(() => { throw new Error('expected rejection') }, (e: unknown) => e as { status: number; code: string; dbCode?: string })

describe('database error mapping for diagnostics', () => {
  it.each([
    ['28000', 401, 'TERMINAL_LOCKED'], ['42501', 403, 'TECHNICIAN_REQUIRED'], ['23505', 409, 'CONFLICT'], ['P0002', 404, 'NOT_FOUND'],
    ['22023', 400, 'VALIDATION'], ['PGRST202', 500, 'DB_ERROR'], ['42883', 500, 'DB_ERROR'], ['', 503, 'DB_UNAVAILABLE'],
  ])('SQLSTATE %s → HTTP %i %s', async (sqlstate, status, code) => {
    const error = await caught(rpc(client({ code: sqlstate, message: 'x' }), 'lms_assets'))
    expect(error).toMatchObject({ status, code })
  })
  it('keeps the SQLSTATE for the log line', async () => {
    expect(await caught(rpc(client({ code: '42883', message: 'x' }), 'lms_assets'))).toMatchObject({ dbCode: '42883' })
  })
  it('raises CONFIG_MISSING when Supabase variables are absent', () => {
    delete process.env.SUPABASE_URL
    expect(() => database()).toThrow(expect.objectContaining({ status: 503, code: 'CONFIG_MISSING' }))
  })
})
