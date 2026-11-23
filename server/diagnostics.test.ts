import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './http'
import { codeForStatus, ERROR_CODES } from './diagnostics'
import { ERROR_CODE_GUIDE } from '../src/lib/diagnostics'

const mocks = vi.hoisted(() => ({ database: vi.fn(), rpc: vi.fn(), technician: vi.fn() }))
vi.mock('./database', () => mocks)
import handler from '../api/index'

async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  const headers: Record<string, string> = { host: 'lab.example', origin: 'https://lab.example', ...init.headers }
  const req = Object.assign(Readable.from([]), { url: `/api/${path}`, method: init.method ?? 'GET', headers, body: init.body }) as IncomingMessage & { body?: unknown }
  const out = new Map<string, string>(); let body = ''
  const res = { statusCode: 200, setHeader(n: string, v: string) { out.set(n.toLowerCase(), v); return this }, end(v?: string) { body = v ?? ''; return this } } as unknown as ServerResponse
  await handler(req, res)
  return { status: res.statusCode, headers: out, json: () => JSON.parse(body) }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined)
  process.env.SUPABASE_URL = 'https://example.supabase.co'; process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test'
  mocks.database.mockReturnValue({})
})
afterEach(() => { delete process.env.SUPABASE_URL; delete process.env.SUPABASE_PUBLISHABLE_KEY; vi.restoreAllMocks() })

describe('health check', () => {
  it('reports ok when the database refuses the dummy terminal token', async () => {
    mocks.rpc.mockRejectedValue(new ApiError(401, 'locked', 'TERMINAL_LOCKED'))
    const res = await call('health')
    expect(res.status).toBe(200)
    expect(res.json()).toMatchObject({ status: 'ok', checks: [{ name: 'config', ok: true }, { name: 'database', ok: true }] })
    expect(res.json().requestId).toMatch(/^req_[0-9a-f]{10}$/)
    expect(mocks.rpc).toHaveBeenCalledWith({}, 'lms_terminal_status', { p_terminal_token: '0'.repeat(64) })
  })
  it('needs no terminal cookie and exposes no secrets', async () => {
    mocks.rpc.mockRejectedValue(new ApiError(401, 'locked', 'TERMINAL_LOCKED'))
    const text = JSON.stringify((await call('health')).json())
    expect(text).not.toContain('sb_publishable_test'); expect(text).not.toContain('example.supabase.co')
  })
  it('reports CONFIG_MISSING with 503 when the Supabase variables are absent', async () => {
    delete process.env.SUPABASE_PUBLISHABLE_KEY
    const res = await call('health')
    expect(res.status).toBe(503)
    expect(res.json().checks).toEqual([expect.objectContaining({ name: 'config', ok: false, code: 'CONFIG_MISSING' })])
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('reports DB_UNAVAILABLE when Supabase cannot be reached', async () => {
    mocks.rpc.mockRejectedValue(new ApiError(503, 'down', 'DB_UNAVAILABLE', 'NETWORK'))
    const res = await call('health')
    expect(res.status).toBe(503)
    expect(res.json().checks[1]).toMatchObject({ name: 'database', ok: false, code: 'DB_UNAVAILABLE' })
  })
  it('reports DB_ERROR with the SQLSTATE when the gate function is missing', async () => {
    mocks.rpc.mockRejectedValue(new ApiError(500, 'x', 'DB_ERROR', 'PGRST202'))
    const res = await call('health')
    expect(res.json().checks[1]).toMatchObject({ ok: false, code: 'DB_ERROR', detail: expect.stringContaining('PGRST202') })
  })
})

describe('error codes, request IDs and logs', () => {
  it('adds a code and request ID to every error and the X-Request-Id header', async () => {
    const res = await call('assets')
    expect(res.status).toBe(401)
    const body = res.json()
    expect(body.code).toBe('TERMINAL_LOCKED')
    expect(body.requestId).toBe(res.headers.get('x-request-id'))
  })
  it('fills a default code when a route error has none', async () => {
    const res = await call('nowhere', { headers: { cookie: `lms_terminal=${'a'.repeat(64)}` } })
    expect(res.status).toBe(404); expect(res.json().code).toBe('NOT_FOUND')
    const put = await call('assets', { method: 'PUT' })
    expect(put.json().code).toBe('METHOD_NOT_ALLOWED')
  })
  it('writes one JSON log line per request with status, duration and SQLSTATE', async () => {
    mocks.rpc.mockRejectedValue(new ApiError(500, 'x', 'DB_ERROR', '42883'))
    const res = await call('assets', { headers: { cookie: `lms_terminal=${'a'.repeat(64)}` } })
    const line = JSON.parse(vi.mocked(console.error).mock.calls[0][0] as string)
    expect(line).toMatchObject({ level: 'error', svc: 'lms-api', route: 'assets', status: 500, code: 'DB_ERROR', dbCode: '42883', requestId: res.json().requestId })
    expect(typeof line.ms).toBe('number')
  })
  it('hides unexpected exceptions behind INTERNAL', async () => {
    mocks.rpc.mockRejectedValue(new TypeError('boom'))
    const res = await call('assets', { headers: { cookie: `lms_terminal=${'a'.repeat(64)}` } })
    expect(res.status).toBe(500); expect(res.json()).toMatchObject({ code: 'INTERNAL' }); expect(JSON.stringify(res.json())).not.toContain('boom')
  })
  it('keeps the server and Diagnostics-page code tables in step', () => {
    const shown = ERROR_CODE_GUIDE.map(row => row.code)
    for (const code of Object.keys(ERROR_CODES)) expect(shown).toContain(code)
    expect(codeForStatus(413)).toBe('PAYLOAD_TOO_LARGE')
  })
})
