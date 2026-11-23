import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './http'
import type { ReportRow, TechnicianUsage } from '../src/lib/domain'

const mocks = vi.hoisted(() => ({ database: vi.fn(), rpc: vi.fn(), technician: vi.fn() }))
vi.mock('./database', () => mocks)
import handler from '../api/index'

const terminalToken = 'a'.repeat(64)
const classEndsAt = () => new Date(Date.now() + 2 * 3_600_000).toISOString()
const usageId = '0b6c3f1e-2d4a-4b8c-9e1f-3a5d7c9b1e2f'
const renewedToken = 'b'.repeat(64)
const anonymousClient = { access: 'anonymous' }
const technicianClient = { access: 'technician' }
const usage: TechnicianUsage = {
  id: 'usage-1', assetId: 'V313-001', category: 'Instructional', checkedOutAt: '2026-10-15T01:00:00.000Z',
  returnedAt: '2026-10-15T03:00:00.000Z', hours: 2, condition: 'Serviceable / Good', remarks: 'Returned in good condition.', borrowerId: 'PRIVATE-STUDENT-001',
}
const reportRow: ReportRow = {
  Unit: 'Oscilloscope · V313-001 / SERIAL-001', 'Date Purchased': '2024-01-01',
  'Hours Utilized': '2 h (Instructional: 2 h; Thesis/Research: 0 h; Others: 0 h)', Remarks: 'Calibration current.', Condition: 'Serviceable / Good',
}

type RequestOptions = { method?: string; headers?: Record<string, string>; body?: unknown; unlocked?: boolean; technician?: boolean }
async function request(path: string, options: RequestOptions = {}) {
  const headers: Record<string, string> = { host: 'lab.example', origin: 'https://lab.example' }
  if (options.unlocked !== false) headers.cookie = `lms_terminal=${terminalToken}`
  if (options.technician) headers.authorization = 'Bearer test-technician-jwt'
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  Object.assign(headers, options.headers)
  const req = Object.assign(Readable.from([]), { url: `/api/${path}`, method: options.method ?? 'GET', headers, body: options.body }) as IncomingMessage & { body?: unknown }
  const responseHeaders = new Map<string, string>()
  let result: string | Buffer = ''
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) { responseHeaders.set(name.toLowerCase(), value); return this },
    end(value?: string | Buffer) { result = value ?? ''; return this },
  } as unknown as ServerResponse
  await handler(req, res)
  return { status: res.statusCode, headers: responseHeaders, body: result, text: () => result.toString(), json: () => JSON.parse(result.toString()) }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.database.mockReturnValue(anonymousClient)
  mocks.technician.mockImplementation(async (req: IncomingMessage) => {
    if (req.headers.authorization !== 'Bearer test-technician-jwt') throw new ApiError(401, 'Technician authentication required.', 'TECHNICIAN_REQUIRED')
    return technicianClient
  })
  mocks.rpc.mockImplementation(async (_client: unknown, name: string) => {
    if (name === 'lms_terminal_status') return { unlocked: true, expiresAt: '2026-10-15T09:00:00.000Z' }
    if (name === 'lms_open_terminal') return { token: renewedToken, expiresAt: '2026-10-15T09:00:00.000Z' }
    if (name === 'lms_history' || name === 'lms_technician_history') return [usage]
    if (name === 'lms_reports') return [reportRow]
    if (name === 'lms_assets') return [{ id: 'V313-001', name: 'Oscilloscope' }]
    return null
  })
})

describe('terminal authorization and private API responses', () => {
  it('reports a locked session without querying data and blocks locked equipment access', async () => {
    const session = await request('session', { unlocked: false })
    expect(session.json()).toEqual({ unlocked: false })
    const assets = await request('assets', { unlocked: false })
    expect(assets.status).toBe(401)
    expect(assets.json().code).toBe('TERMINAL_LOCKED')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not accept a malformed terminal cookie as authorization', async () => {
    const result = await request('assets', { headers: { cookie: 'lms_terminal=untrusted' } })
    expect(result.status).toBe(401)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('returns only the public allowlist even if history accidentally contains private fields', async () => {
    const result = await request('history?assetId=V313-001')
    expect(result.status).toBe(200)
    expect(result.json()[0]).toEqual({ id: usage.id, assetId: usage.assetId, category: usage.category, checkedOutAt: usage.checkedOutAt, returnedAt: usage.returnedAt, hours: usage.hours, condition: usage.condition, remarks: usage.remarks })
    expect(result.text()).not.toContain('borrowerId')
    expect(result.text()).not.toContain('PRIVATE-STUDENT-001')
    expect(mocks.technician).not.toHaveBeenCalled()
    expect(result.headers.get('cache-control')).toBe('private, no-store')
    expect(result.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('requires technician authentication before returning borrower linkage', async () => {
    const denied = await request('history?private=1&assetId=V313-001')
    expect(denied.status).toBe(401)
    expect(mocks.rpc.mock.calls.some(call => call[1] === 'lms_technician_history')).toBe(false)
    const allowed = await request('history?private=1&assetId=V313-001', { technician: true })
    expect(allowed.status).toBe(200)
    expect(allowed.json()[0].borrowerId).toBe(usage.borrowerId)
    expect(mocks.rpc).toHaveBeenCalledWith(technicianClient, 'lms_technician_history', { p_asset_id: 'V313-001' })
  })

  it('requires a valid terminal as well as technician authentication for private requests', async () => {
    mocks.rpc.mockImplementation(async (_client: unknown, name: string) => {
      if (name === 'lms_terminal_status') throw new ApiError(401, 'Expired terminal.', 'TERMINAL_LOCKED')
      return []
    })
    const result = await request('history?private=1', { technician: true })
    expect(result.status).toBe(401)
    expect(mocks.technician).not.toHaveBeenCalled()
  })

  it('sets an HttpOnly secure terminal cookie after technician verification without exposing its token in JSON', async () => {
    const result = await request('session', { method: 'POST', technician: true, unlocked: false, headers: { 'x-forwarded-proto': 'https' } })
    expect(result.status).toBe(200)
    expect(result.json()).toEqual({ unlocked: true, expiresAt: '2026-10-15T09:00:00.000Z' })
    expect(result.text()).not.toContain(renewedToken)
    expect(result.headers.get('set-cookie')).toContain(`lms_terminal=${renewedToken}`)
    for (const flag of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/']) expect(result.headers.get('set-cookie')).toContain(flag)
    expect(result.headers.get('set-cookie')).not.toMatch(/Max-Age|Expires=/)
    expect(mocks.rpc).toHaveBeenCalledWith(technicianClient, 'lms_open_terminal')
  })

  it('revokes an unlocked terminal on logout and clears its browser cookie', async () => {
    const result = await request('session', { method: 'DELETE' })
    expect(result.status).toBe(200)
    expect(result.json()).toEqual({ unlocked: false })
    expect(mocks.rpc).toHaveBeenCalledWith(anonymousClient, 'lms_close_terminal', { p_terminal_token: terminalToken })
    expect(result.headers.get('set-cookie')).toContain('Max-Age=0')
  })

  it('allows a fresh technician sign-in to replace an already expired terminal cookie', async () => {
    mocks.rpc.mockImplementation(async (_client: unknown, name: string) => {
      if (name === 'lms_close_terminal') throw new ApiError(401, 'Expired terminal.', 'TERMINAL_LOCKED')
      if (name === 'lms_open_terminal') return { token: renewedToken, expiresAt: '2026-10-15T09:00:00.000Z' }
      return null
    })
    const result = await request('session', { method: 'POST', technician: true })
    expect(result.status).toBe(200)
    expect(result.headers.get('set-cookie')).toContain(renewedToken)
  })

  it('allows logout to clear a cookie whose terminal was already locked or expired', async () => {
    mocks.rpc.mockRejectedValue(new ApiError(401, 'Expired terminal.', 'TERMINAL_LOCKED'))
    const result = await request('session', { method: 'DELETE' })
    expect(result.status).toBe(200)
    expect(result.json()).toEqual({ unlocked: false })
    expect(result.headers.get('set-cookie')).toContain('Max-Age=0')
  })
})

describe('mutation boundaries and request validation', () => {
  it.each(['https://other.example', 'https://lab.example.attacker.example', 'null', ''])('rejects untrusted or missing action origins before any database call (%s)', async origin => {
    const result = await request('checkout', { method: 'POST', headers: { origin }, body: { assetId: 'V313-001', studentId: 'abcd-20261234', category: 'Instructional' } })
    expect(result.status).toBe(403)
    expect(result.json().code).toBe('BAD_ORIGIN')
    expect(mocks.database).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('sends student checkout only through its token-gated RPC and does not echo the student ID', async () => {
    const ends = classEndsAt()
    const result = await request('checkout', { method: 'POST', body: { assetId: 'V313-001', studentId: 'abcd-20261234', category: 'Instructional', classEndsAt: ends, acknowledged: true } })
    expect(result.status).toBe(200)
    expect(result.json()).toEqual({ ok: true })
    expect(result.text()).not.toContain('abcd-20261234')
    expect(mocks.rpc).toHaveBeenCalledWith(anonymousClient, 'lms_checkout', { p_terminal_token: terminalToken, p_asset_id: 'V313-001', p_student_id: 'ABCD-20261234', p_category: 'Instructional', p_due_at: new Date(new Date(ends).getTime() - 15 * 60_000).toISOString(), p_acknowledged: true })
  })

  it.each(['Thesis/Research', 'Others'])('checks out %s use without a class end time or due time', async category => {
    const result = await request('checkout', { method: 'POST', body: { assetId: 'V313-001', studentId: '12345678', category, classEndsAt: classEndsAt(), acknowledged: true } })
    expect(result.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith(anonymousClient, 'lms_checkout', { p_terminal_token: terminalToken, p_asset_id: 'V313-001', p_student_id: '12345678', p_category: category, p_due_at: null, p_acknowledged: true })
  })

  it('still requires the borrowing agreement for non-instructional checkout', async () => {
    const result = await request('checkout', { method: 'POST', body: { assetId: 'V313-001', studentId: '12345678', category: 'Others' } })
    expect(result.status).toBe(400)
    expect(result.json().error).toContain('borrowing agreement')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it.each([undefined, false, 'yes'])('rejects checkout until the borrowing agreement is accepted (%s)', async acknowledged => {
    const result = await request('checkout', { method: 'POST', body: { assetId: 'V313-001', studentId: '12345678', category: 'Instructional', classEndsAt: classEndsAt(), acknowledged } })
    expect(result.status).toBe(400)
    expect(result.json().error).toContain('borrowing agreement')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it.each([undefined, 'not a time', '15:30', new Date(Date.now() + 10 * 60_000).toISOString(), new Date(Date.now() - 3_600_000).toISOString()])('rejects a missing, invalid or too-soon class end time (%s)', async ends => {
    const result = await request('checkout', { method: 'POST', body: { assetId: 'V313-001', studentId: '12345678', category: 'Instructional', classEndsAt: ends, acknowledged: true } })
    expect(result.status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('records a student return without a condition, through the terminal only', async () => {
    const result = await request('return', { method: 'POST', body: { assetId: 'V313-001', hours: 1, remarks: 'Fine.' } })
    expect(result.status).toBe(200)
    expect(mocks.technician).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledWith(anonymousClient, 'lms_return', { p_terminal_token: terminalToken, p_asset_id: 'V313-001', p_hours: 1, p_condition: null, p_remarks: 'Fine.' })
  })

  it('requires a technician to record a condition with the return', async () => {
    const denied = await request('return', { method: 'POST', body: { assetId: 'V313-001', hours: 1, condition: 'Needs Repair', remarks: 'Bent pin.' } })
    expect(denied.status).toBe(401)
    expect(mocks.rpc.mock.calls.some(call => call[1] === 'lms_return')).toBe(false)
    const allowed = await request('return', { method: 'POST', technician: true, body: { assetId: 'V313-001', hours: 1, condition: 'Needs Repair', remarks: 'Bent pin.' } })
    expect(allowed.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith(technicianClient, 'lms_return', expect.objectContaining({ p_condition: 'Needs Repair' }))
  })

  it('saves a technician inspection and validates its fields', async () => {
    const body = { usageId, condition: 'Needs Repair', liability: 'Reimbursement required', notes: 'Cracked knob.' }
    expect((await request('inspect', { method: 'POST', body })).status).toBe(401)
    const result = await request('inspect', { method: 'POST', technician: true, body })
    expect(result.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith(technicianClient, 'lms_inspect_return', { p_usage_id: usageId, p_condition: 'Needs Repair', p_liability: 'Reimbursement required', p_notes: 'Cracked knob.' })
    for (const bad of [{ ...body, usageId: 'x' }, { ...body, condition: 'Broken' }, { ...body, liability: 'Maybe' }, { ...body, notes: 'n'.repeat(2001) }]) {
      expect((await request('inspect', { method: 'POST', technician: true, body: bad })).status).toBe(400)
    }
  })

  it.each(['', '1234', '1'.repeat(101), '12345678x', 'DROP TABLE', 42])('rejects an invalid student ID before checkout (%s)', async studentId => {
    const result = await request('checkout', { method: 'POST', body: { assetId: 'V313-001', studentId, category: 'Instructional', classEndsAt: classEndsAt(), acknowledged: true } })
    expect(result.status).toBe(400)
    expect(result.json().error).toContain('valid student ID')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it.each([0, -1, Infinity, NaN, 1_000_001])('rejects invalid utilized hours before mutation (%s)', async hours => {
    const result = await request('return', { method: 'POST', body: { assetId: 'V313-001', hours, condition: 'Serviceable / Good', remarks: 'Good.' } })
    expect(result.status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('blocks technician asset deletion from a student terminal', async () => {
    const result = await request('assets?assetId=V313-001', { method: 'DELETE' })
    expect(result.status).toBe(401)
    expect(mocks.rpc.mock.calls.some(call => call[1] === 'lms_delete_asset')).toBe(false)
  })

  it('blocks technician asset updates from a student terminal', async () => {
    const result = await request('assets', { method: 'POST', body: { asset: { id: 'V313-001', photoDataUrl: '' } } })
    expect(result.status).toBe(401)
    expect(mocks.rpc.mock.calls.some(call => call[1] === 'lms_save_asset')).toBe(false)
  })

  it('rejects unsupported methods with the allowed method list', async () => {
    const result = await request('assets', { method: 'PUT' })
    expect(result.status).toBe(405)
    expect(result.headers.get('allow')).toBe('GET, POST, DELETE')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not disclose internal exception messages', async () => {
    mocks.rpc.mockRejectedValue(new Error('PRIVATE DATABASE DETAILS'))
    const result = await request('assets')
    expect(result.status).toBe(500)
    expect(result.text()).not.toContain('PRIVATE DATABASE DETAILS')
  })
})

describe('report authorization and downloads', () => {
  const reportPath = 'reports?from=2026-10-01&to=2026-10-15&room=V313'
  it('blocks report inspection from the anonymous student mode', async () => {
    const result = await request(reportPath)
    expect(result.status).toBe(401)
    expect(mocks.rpc.mock.calls.some(call => call[1] === 'lms_reports')).toBe(false)
  })

  it('uses the selected room and inclusive date range for the technician report preview', async () => {
    const result = await request(reportPath, { technician: true })
    expect(result.status).toBe(200)
    expect(result.json()).toEqual([reportRow])
    expect(Object.keys(result.json()[0])).toEqual(['Unit', 'Date Purchased', 'Hours Utilized', 'Remarks', 'Condition'])
    expect(mocks.rpc).toHaveBeenCalledWith(technicianClient, 'lms_reports', { p_from: '2026-10-01', p_to: '2026-10-15', p_room: 'V313' })
  })

  it.each(['reports?from=2026-10-16&to=2026-10-15&room=V313', 'reports?from=2026-02-30&to=2026-10-15&room=V313', 'reports?from=2026-10-01&to=2026-10-15&room=UNKNOWN', `${reportPath}&format=html`])('rejects invalid export parameters before report generation (%s)', async path => {
    const result = await request(path, { technician: true })
    expect(result.status).toBe(400)
    expect(mocks.rpc.mock.calls.some(call => call[1] === 'lms_reports')).toBe(false)
  })

  it('downloads a real CSV attachment with exactly the mandatory five headers', async () => {
    const result = await request(`${reportPath}&format=csv`, { technician: true })
    expect(result.status).toBe(200)
    expect(result.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(result.headers.get('content-disposition')).toBe('attachment; filename="LMS_V313_Utilization_2026-10-01_2026-10-15.csv"')
    expect(result.text().split('\r\n')[0]).toBe('\ufeffUnit,Date Purchased,Hours Utilized,Remarks,Condition')
  })

  it('downloads a PDF document rather than an HTML print page', async () => {
    const result = await request(`${reportPath}&format=pdf`, { technician: true })
    expect(result.status).toBe(200)
    expect(result.headers.get('content-type')).toBe('application/pdf')
    expect(result.headers.get('content-disposition')).toContain('.pdf"')
    expect(Buffer.isBuffer(result.body)).toBe(true)
    expect(result.body.toString().slice(0, 5)).toBe('%PDF-')
  })
})
