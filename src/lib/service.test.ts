import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ signInWithPassword: vi.fn(), signOut: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => ({ auth })) }))
import { REQUEST_TIMEOUT_MS, checkHealth, clearDiagnostics, describeError, recentDiagnostics, closeLabSession, getLabSession, hasTechnicianAccess, isConnectionError, isLabSessionClosePending, leaveTechnicianMode, onAccessError, service, signInTechnician } from './service'
import type { Asset } from './domain'

const fetchMock = vi.fn<typeof fetch>()
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const headersOfLastCall = () => new Headers(fetchMock.mock.calls.at(-1)?.[1]?.headers)

beforeEach(async () => {
  auth.signOut.mockResolvedValue({ error: null })
  await leaveTechnicianMode()
  vi.clearAllMocks()
  vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-key')
  auth.signInWithPassword.mockResolvedValue({ data: { session: { access_token: 'private-technician-token' } }, error: null })
  auth.signOut.mockResolvedValue({ error: null })
  fetchMock.mockResolvedValue(jsonResponse({ unlocked: true, expiresAt: '2026-10-16T00:00:00Z' }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(async () => {
  if (isLabSessionClosePending()) { fetchMock.mockResolvedValue(jsonResponse({ unlocked: false })); await closeLabSession() }
  vi.unstubAllEnvs(); vi.unstubAllGlobals()
})

describe('laboratory session client', () => {
  it('maps the temporary username through Supabase and unlocks the terminal using a bearer token', async () => {
    await signInTechnician('technician', 'entered-password')
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: 'technician@lms.invalid', password: 'entered-password' })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/session', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }))
    expect(headersOfLastCall().get('Authorization')).toBe('Bearer private-technician-token')
    expect(hasTechnicianAccess()).toBe(true)
  })

  it('checks terminal access without sending technician credentials', async () => {
    await signInTechnician('technician', 'entered-password')
    fetchMock.mockResolvedValueOnce(jsonResponse({ unlocked: true }))
    await expect(getLabSession()).resolves.toEqual({ unlocked: true })
    expect(headersOfLastCall().has('Authorization')).toBe(false)
  })

  it('clears privileged access when entering student mode and closes the terminal without a bearer token', async () => {
    await signInTechnician('technician', 'entered-password')
    const signOut = leaveTechnicianMode()
    expect(hasTechnicianAccess()).toBe(false)
    await signOut
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await closeLabSession()
    expect(fetchMock).toHaveBeenLastCalledWith('/api/session', expect.objectContaining({ method: 'DELETE', credentials: 'same-origin' }))
    expect(headersOfLastCall().has('Authorization')).toBe(false)
  })

  it('does not unlock the browser after invalid credentials', async () => {
    auth.signInWithPassword.mockResolvedValueOnce({ data: { session: null }, error: { message: 'Invalid login credentials' } })
    await expect(signInTechnician('technician', 'wrong-password')).rejects.toThrow('Check your technician username and password')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(hasTechnicianAccess()).toBe(false)
  })

  it('keeps a failed terminal closure locked across session checks until retry succeeds', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) })
    await signInTechnician('technician', 'entered-password')
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(closeLabSession()).rejects.toThrow('No connection to the laboratory server')
    expect(hasTechnicianAccess()).toBe(false)
    expect(isLabSessionClosePending()).toBe(true)
    expect(values.get('lms-terminal-close-pending')).toBe('1')
    const calls = fetchMock.mock.calls.length
    await expect(getLabSession()).resolves.toEqual({ unlocked: false })
    expect(fetchMock).toHaveBeenCalledTimes(calls)
    fetchMock.mockResolvedValueOnce(jsonResponse({ unlocked: false }))
    await closeLabSession()
    expect(isLabSessionClosePending()).toBe(false)
    expect(values.has('lms-terminal-close-pending')).toBe(false)
  })
})

describe('private data and endpoint contracts', () => {
  it('requests private history only for the technician view', async () => {
    await signInTechnician('technician', 'entered-password')
    fetchMock.mockImplementation(async () => jsonResponse([]))
    await service.listHistory('technician', 'V313-001')
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/history?assetId=V313-001&private=1')
    expect(headersOfLastCall().get('Authorization')).toBe('Bearer private-technician-token')
    for (const role of ['student', 'auditor'] as const) {
      await service.listHistory(role, 'V313-001')
      expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/history?assetId=V313-001')
      expect(headersOfLastCall().has('Authorization')).toBe(false)
    }
  })

  it('sends the borrower code under the backend checkout contract and blocks auditor changes', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }))
    await service.checkout('student', { assetId: 'V313-001', borrowerId: 'K7Q2MX', category: 'Instructional', classEndsAt: '2026-11-23T09:00:00.000Z', acknowledged: true })
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({ assetId: 'V313-001', borrowerCode: 'K7Q2MX', category: 'Instructional', classEndsAt: '2026-11-23T09:00:00.000Z', acknowledged: true })
    expect(headersOfLastCall().has('Authorization')).toBe(false)
    const calls = fetchMock.mock.calls.length
    await expect(service.checkout('auditor', { assetId: 'V313-001', borrowerId: 'K7Q2MX', category: 'Instructional', classEndsAt: '2026-11-23T09:00:00.000Z', acknowledged: true })).rejects.toThrow('selected view')
    expect(fetchMock).toHaveBeenCalledTimes(calls)
  })

  it('never sends a condition from the student view and sends inspections only as a technician', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }))
    await service.returnAsset('student', { assetId: 'V313-001', hours: 1, condition: 'Serviceable / Good', remarks: 'Fine.' })
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({ assetId: 'V313-001', hours: 1, remarks: 'Fine.' })
    const calls = fetchMock.mock.calls.length
    await expect(service.inspectReturn('student', { usageId: 'u', condition: 'Needs Repair', liability: 'Replacement required', notes: 'x' })).rejects.toThrow('selected view')
    expect(fetchMock).toHaveBeenCalledTimes(calls)
  })

  it('signals terminal expiry and removes privileged access on authenticated errors', async () => {
    await signInTechnician('technician', 'entered-password')
    const listener = vi.fn()
    const unsubscribe = onAccessError(listener)
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Session expired', code: 'TERMINAL_LOCKED' }, 401))
    await expect(service.listAssets('technician')).rejects.toThrow('Session expired')
    expect(listener).toHaveBeenCalledWith('TERMINAL_LOCKED')
    expect(hasTechnicianAccess()).toBe(false)
    unsubscribe()
  })

  it('downloads report files from the authenticated backend with the selected room', async () => {
    await signInTechnician('technician', 'entered-password')
    fetchMock.mockResolvedValueOnce(new Response('server-generated-pdf', { headers: { 'Content-Type': 'application/pdf' } }))
    const result = await service.exportReport('auditor', '2026-09-01', '2026-12-31', 'V302A', 'pdf')
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/reports?from=2026-09-01&to=2026-12-31&room=V302A&format=pdf')
    expect(headersOfLastCall().get('Authorization')).toBe('Bearer private-technician-token')
    expect(await result.text()).toBe('server-generated-pdf')
  })

  it('does not return private history after technician access has been cleared', async () => {
    await signInTechnician('technician', 'entered-password')
    let finish!: (response: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const history = service.listHistory('technician')
    const rejection = expect(history).rejects.toMatchObject({ code: 'STALE_SESSION' })
    await leaveTechnicianMode()
    finish(jsonResponse([{ borrowerId: 'PRIVATE-STUDENT-ID' }]))
    await rejection
    expect(hasTechnicianAccess()).toBe(false)
  })

  it('ignores a delayed old-token error after a new technician sign-in', async () => {
    await signInTechnician('technician', 'entered-password')
    let finish!: (response: Response) => void
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const oldRequest = service.listHistory('technician')
    const rejection = expect(oldRequest).rejects.toMatchObject({ code: 'STALE_SESSION' })
    await leaveTechnicianMode()
    fetchMock.mockResolvedValueOnce(jsonResponse({ unlocked: true }))
    await signInTechnician('technician', 'entered-password')
    const listener = vi.fn(), unsubscribe = onAccessError(listener)
    finish(jsonResponse({ error: 'Old sign-in expired', code: 'TECHNICIAN_REQUIRED' }, 401))
    await rejection
    expect(listener).not.toHaveBeenCalled()
    expect(hasTechnicianAccess()).toBe(true)
    unsubscribe()
  })

  it('checks access again when a private JSON body finishes reading', async () => {
    await signInTechnician('technician', 'entered-password')
    let finishBody!: (body: unknown) => void
    const response = jsonResponse([])
    const readBody = vi.spyOn(response, 'json').mockImplementation(() => new Promise(resolve => { finishBody = resolve }))
    fetchMock.mockResolvedValueOnce(response)
    const history = service.listHistory('technician')
    const rejection = expect(history).rejects.toMatchObject({ code: 'STALE_SESSION' })
    await vi.waitFor(() => expect(readBody).toHaveBeenCalled())
    await leaveTechnicianMode()
    finishBody([{ borrowerId: 'PRIVATE-STUDENT-ID' }])
    await rejection
  })

  it('requests reauthentication for expired tokens and removed technician privileges', async () => {
    const listener = vi.fn(), unsubscribe = onAccessError(listener)
    for (const status of [401, 403]) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ unlocked: true }))
      await signInTechnician('technician', 'entered-password')
      fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Sign in again', code: 'TECHNICIAN_REQUIRED' }, status))
      await expect(service.listHistory('technician')).rejects.toMatchObject({ code: 'TECHNICIAN_REQUIRED' })
      expect(hasTechnicianAccess()).toBe(false)
    }
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('preserves server photo URLs on edit and omits the photo after removal', async () => {
    await signInTechnician('technician', 'entered-password')
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true }))
    const asset: Asset = { id: 'V313-001', name: 'Oscilloscope', manufacturer: 'Rigol', model: 'DS1054Z', serial: 'SN-001', room: 'V313', purchasedOn: '2025-01-01', lastCalibratedOn: '2025-01-01', condition: 'Serviceable / Good', status: 'Available', remarks: '', photoDataUrl: '/api/photos/V313-001?v=123' }
    await service.saveAsset('technician', asset)
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)).asset.photoDataUrl).toBe('/api/photos/V313-001?v=123')
    await service.saveAsset('technician', { ...asset, photoDataUrl: undefined })
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)).asset).not.toHaveProperty('photoDataUrl')
  })
})

describe('connection failures', () => {
  it('replaces the raw browser error with a plain offline message', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const error = await service.listAssets('student').catch(e => e)
    expect(error).toMatchObject({ code: 'NETWORK', message: expect.stringContaining('No connection to the laboratory server') })
    expect(isConnectionError(error)).toBe(true)
  })

  it('gives up after the request timeout instead of waiting forever', async () => {
    vi.useFakeTimers()
    try {
      fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))) }))
      const pending = service.listAssets('student').catch(e => e)
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
      expect(await pending).toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('took too long') })
    } finally { vi.useRealTimers() }
  })
})


describe('diagnostics in the browser', () => {
  it('records failed requests with code and reference, and appends them to the message', async () => {
    clearDiagnostics()
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'The laboratory database cannot be reached right now.', code: 'DB_UNAVAILABLE', requestId: 'req_0123456789' }, 503))
    const error = await service.listAssets('student').catch((e: unknown) => e)
    expect(describeError(error, '')).toBe('The laboratory database cannot be reached right now. (Code DB_UNAVAILABLE · Ref req_0123456789)')
    expect(recentDiagnostics()[0]).toMatchObject({ method: 'GET', route: '/assets', status: 503, code: 'DB_UNAVAILABLE', requestId: 'req_0123456789' })
  })
  it('records network failures as NETWORK with status 0', async () => {
    clearDiagnostics()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await service.listAssets('student').catch(() => undefined)
    expect(recentDiagnostics()[0]).toMatchObject({ status: 0, code: 'NETWORK' })
  })
  it('returns a down report instead of throwing when the health check cannot reach the API', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(checkHealth()).resolves.toMatchObject({ status: 'down', checks: [{ name: 'api', ok: false, code: 'NETWORK' }] })
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'down', time: 't', requestId: 'r', version: {}, checks: [{ name: 'database', ok: false, code: 'DB_UNAVAILABLE', detail: '' }] }, 503))
    await expect(checkHealth()).resolves.toMatchObject({ status: 'down', checks: [{ code: 'DB_UNAVAILABLE' }] })
  })
})
