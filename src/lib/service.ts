import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Asset, Category, Condition, LaboratoryRoom, Liability, ReportRow, Role, TechnicianUsage, Usage } from './domain'
import type { RoomLayout, TagBinding, TrackingSnapshot } from './tracking'

export type LabSession = { unlocked: boolean; expiresAt?: string }
type AccessErrorCode = 'TERMINAL_LOCKED' | 'TECHNICIAN_REQUIRED'
export class ServiceError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string, public readonly requestId?: string) { super(message); this.name = 'ServiceError' }
}

/** Diagnostics: the last errors this browser saw, newest first. Kept in memory only (no borrower codes are recorded). */
export type DiagnosticEvent = { at: string; method: string; route: string; status: number; code: string; requestId?: string; message: string; ms: number }
export const DIAGNOSTIC_LOG_SIZE = 25
const diagnosticEvents: DiagnosticEvent[] = []
const diagnosticListeners = new Set<() => void>()
export function recentDiagnostics(): readonly DiagnosticEvent[] { return diagnosticEvents }
export function onDiagnostics(listener: () => void) { diagnosticListeners.add(listener); return () => { diagnosticListeners.delete(listener) } }
export function clearDiagnostics() { diagnosticEvents.length = 0; for (const listener of diagnosticListeners) listener() }
function recordDiagnostic(event: DiagnosticEvent) {
  diagnosticEvents.unshift({ ...event, route: event.route.replace(/([?&](assetId|from|to)=)[^&]*/g, '$1…') })
  diagnosticEvents.length = Math.min(diagnosticEvents.length, DIAGNOSTIC_LOG_SIZE)
  for (const listener of diagnosticListeners) listener()
}
/** Short reference line for an error message, e.g. "Code DB_UNAVAILABLE · Ref req_1a2b3c4d5e". */
export function errorReference(cause: unknown): string {
  if (!(cause instanceof ServiceError) || !cause.code) return ''
  return `Code ${cause.code}${cause.requestId ? ` · Ref ${cause.requestId}` : ''}`
}

/** Message for display: the error text followed by its code and reference, when the server supplied them. */
export function describeError(cause: unknown, fallback: string): string {
  const message = cause instanceof Error ? cause.message : fallback, reference = errorReference(cause)
  return reference ? `${message} (${reference})` : message
}

export type HealthCheck = { name: string; ok: boolean; ms?: number; code?: string; detail: string }
export type HealthReport = { status: 'ok' | 'down'; time: string; requestId: string; version: Record<string, string>; checks: HealthCheck[]; latencyMs: number }

export const REQUEST_TIMEOUT_MS = 15_000
/** The request may have reached the server even though no answer came back. */
export function isConnectionError(error: unknown) { return error instanceof ServiceError && (error.code === 'NETWORK' || error.code === 'TIMEOUT') }

let authClient: SupabaseClient | undefined
let accessToken: string | null = null
let authGeneration = 0
let signOutPending: Promise<unknown> = Promise.resolve()
let closePending = false
const CLOSE_PENDING_KEY = 'lms-terminal-close-pending'
const accessListeners = new Set<(code: AccessErrorCode) => void>()

export function isLabSessionClosePending() {
  try { return closePending || sessionStorage.getItem(CLOSE_PENDING_KEY) === '1' }
  catch { return closePending }
}
function setClosePending(value: boolean) {
  closePending = value
  try { if (value) sessionStorage.setItem(CLOSE_PENDING_KEY, '1'); else sessionStorage.removeItem(CLOSE_PENDING_KEY) }
  catch { /* The current tab still remains locked when browser storage is unavailable. */ }
}
function checkGeneration(generation: number) {
  if (generation !== authGeneration) throw new ServiceError('This request belongs to an earlier sign-in.', 409, 'STALE_SESSION')
}

function supabaseAuth() {
  if (authClient) return authClient
  const url = import.meta.env.VITE_SUPABASE_URL
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new Error('Technician sign-in is not configured. Ask the project administrator to complete the connection.')
  authClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  return authClient
}

async function responseError(response: Response, generation: number, method: string, path: string, started: number): Promise<never> {
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string; requestId?: string }
  const requestId = body.requestId ?? response.headers.get('X-Request-Id') ?? undefined
  recordDiagnostic({ at: new Date().toISOString(), method, route: path, status: response.status, code: body.code ?? `HTTP_${response.status}`, requestId, message: body.error ?? '', ms: Math.round(performance.now() - started) })
  checkGeneration(generation)
  const message = (body.error || `The laboratory service returned an error (${response.status}).`).replace(/borrower id/gi, 'Borrower code')
  if ([401, 403].includes(response.status) && (body.code === 'TERMINAL_LOCKED' || body.code === 'TECHNICIAN_REQUIRED')) {
    accessToken = null
    for (const listener of accessListeners) listener(body.code)
  }
  throw new ServiceError(message, response.status, body.code ?? `HTTP_${response.status}`, requestId)
}

async function request(path: string, init: RequestInit = {}, token: string | null = accessToken) {
  const generation = authGeneration
  const headers = new Headers(init.headers)
  if (init.body) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const method = init.method ?? 'GET', started = performance.now()
  let response: Response
  try {
    response = await fetch(`/api${path}`, { ...init, headers, credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
  } catch {
    const error = controller.signal.aborted
      ? new ServiceError('The laboratory server took too long to answer. Check the network and try again.', 0, 'TIMEOUT')
      : new ServiceError('No connection to the laboratory server. Check the network and try again.', 0, 'NETWORK')
    recordDiagnostic({ at: new Date().toISOString(), method, route: path, status: 0, code: error.code!, message: error.message, ms: Math.round(performance.now() - started) })
    throw error
  } finally { clearTimeout(timer) }
  checkGeneration(generation)
  if (!response.ok) return responseError(response, generation, method, path, started)
  return response
}

async function json<T>(path: string, init: RequestInit = {}, token: string | null = accessToken): Promise<T> {
  const generation = authGeneration
  const response = await request(path, init, token)
  if (response.status === 204) return undefined as T
  const body = await response.json() as T
  checkGeneration(generation)
  return body
}

/** Public health check (no sign-in needed). A 503 still carries the report, so it is returned, not thrown. */
export async function checkHealth(): Promise<HealthReport> {
  const started = performance.now(), controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
    const body = await response.json() as Omit<HealthReport, 'latencyMs'>
    return { ...body, latencyMs: Math.round(performance.now() - started) }
  } catch {
    const code = controller.signal.aborted ? 'TIMEOUT' : 'NETWORK'
    return { status: 'down', time: new Date().toISOString(), requestId: '', version: {}, latencyMs: Math.round(performance.now() - started),
      checks: [{ name: 'api', ok: false, code, detail: code === 'TIMEOUT' ? 'The API did not answer within 15 s.' : 'The browser could not reach the API (offline, DNS or blocked).' }] }
  } finally { clearTimeout(timer) }
}

export function hasTechnicianAccess() { return Boolean(accessToken) }
export function onAccessError(listener: (code: AccessErrorCode) => void) {
  accessListeners.add(listener)
  return () => { accessListeners.delete(listener) }
}

export async function getLabSession(): Promise<LabSession> {
  if (isLabSessionClosePending()) return { unlocked: false }
  return json<LabSession>('/session', {}, null)
}

export function leaveTechnicianMode(): Promise<void> {
  accessToken = null
  authGeneration += 1
  const client = authClient
  if (!client) return Promise.resolve()
  signOutPending = signOutPending.catch(() => undefined).then(() => client.auth.signOut({ scope: 'local' })).catch(() => undefined)
  return signOutPending.then(() => undefined)
}

export async function signInTechnician(username: string, password: string): Promise<LabSession> {
  await signOutPending
  const generation = ++authGeneration
  // Technician usernames map to their Supabase Auth alias (username@lms.invalid); a full email is used as entered.
  const name = username.trim().toLowerCase()
  const email = !name || name.includes('@') ? name : `${name}@lms.invalid`
  if (!email || !password) throw new Error('Enter your technician username and password.')
  const client = supabaseAuth()
  const { data, error } = await client.auth.signInWithPassword({ email, password })
  if (error || !data.session?.access_token) throw new Error('Unable to sign in. Check your technician username and password.')
  if (generation !== authGeneration) throw new Error('Sign-in was cancelled. Please try again.')
  const token = data.session.access_token
  try {
    const session = await json<LabSession>('/session', { method: 'POST' }, token)
    if (!session.unlocked) throw new Error('The laboratory browser could not be unlocked. Please try again.')
    if (generation !== authGeneration) throw new Error('Sign-in was cancelled. Please try again.')
    accessToken = token
    // POST /session has confirmed revocation of the prior terminal before reopening it.
    setClosePending(false)
    return session
  } catch (cause) {
    if (generation === authGeneration) await leaveTechnicianMode()
    throw cause
  }
}

export async function closeLabSession(): Promise<void> {
  setClosePending(true)
  const signOut = leaveTechnicianMode()
  await request('/session', { method: 'DELETE' }, null)
  setClosePending(false)
  await signOut
}

function roleToken(role: Role) { return role === 'student' ? null : accessToken }
function allow(role: Role, roles: Role[]) {
  if (!roles.includes(role)) throw new Error('This action is not available in the selected view.')
}
function reportPath(from: string, to: string, room?: LaboratoryRoom, format?: 'csv' | 'pdf') {
  const params = new URLSearchParams({ from, to })
  if (room) params.set('room', room)
  if (format) params.set('format', format)
  return `/reports?${params}`
}

export const service = {
  tracking(room: LaboratoryRoom): Promise<Omit<TrackingSnapshot, 'layout'> & { layout: RoomLayout | null }> { return json(`/tracking?room=${room}`, {}, null) },
  async saveLayout(room: LaboratoryRoom, layout: RoomLayout): Promise<void> { await json('/tracking/layout', { method: 'POST', body: JSON.stringify({ room, layout }) }) },
  async saveTag(binding: TagBinding): Promise<void> { await json('/tracking/tag', { method: 'POST', body: JSON.stringify(binding) }) },
  listAssets(role: Role): Promise<Asset[]> { return json('/assets', {}, roleToken(role)) },
  listHistory(role: Role, assetId?: string): Promise<(Usage | TechnicianUsage)[]> {
    const query = new URLSearchParams()
    if (assetId) query.set('assetId', assetId)
    if (role === 'technician') query.set('private', '1')
    const params = query.size ? `?${query}` : ''
    // Auditor previews use the public history endpoint: no identity linkage is returned.
    return json(`/history${params}`, {}, role === 'technician' ? accessToken : null)
  },
  async checkout(role: Role, input: { assetId: string; borrowerId: string; category: Category; classEndsAt?: string; acknowledged: boolean }): Promise<void> {
    allow(role, ['student', 'technician'])
    await json('/checkout', { method: 'POST', body: JSON.stringify({ assetId: input.assetId, borrowerCode: input.borrowerId, category: input.category, classEndsAt: input.classEndsAt, acknowledged: input.acknowledged }) }, roleToken(role))
  },
  /** Students omit the condition; a technician inspects the equipment afterwards. */
  async returnAsset(role: Role, input: { assetId: string; hours: number; condition?: Condition; remarks: string }): Promise<void> {
    allow(role, ['student', 'technician'])
    const body = role === 'technician' ? input : { assetId: input.assetId, hours: input.hours, remarks: input.remarks }
    await json('/return', { method: 'POST', body: JSON.stringify(body) }, roleToken(role))
  },
  async inspectReturn(role: Role, input: { usageId: string; condition: Condition; liability: Liability; notes: string }): Promise<void> {
    allow(role, ['technician'])
    await json('/inspect', { method: 'POST', body: JSON.stringify(input) })
  },
  async saveAsset(role: Role, input: Asset): Promise<void> {
    allow(role, ['technician'])
    await json('/assets', { method: 'POST', body: JSON.stringify({ asset: input }) })
  },
  async deleteAsset(role: Role, id: string): Promise<void> {
    allow(role, ['technician'])
    await request(`/assets?${new URLSearchParams({ assetId: id })}`, { method: 'DELETE' })
  },
  async sendForCalibration(role: Role, input: { assetId: string; transitStart: string; estimatedReturn: string }): Promise<void> {
    allow(role, ['technician'])
    await json('/calibration/send', { method: 'POST', body: JSON.stringify(input) })
  },
  async completeCalibration(role: Role, assetId: string, calibrationDate: string): Promise<void> {
    allow(role, ['technician'])
    await json('/calibration/complete', { method: 'POST', body: JSON.stringify({ assetId, calibrationDate }) })
  },
  reports(role: Role, from: string, to: string, room?: LaboratoryRoom): Promise<ReportRow[]> {
    allow(role, ['technician', 'auditor'])
    return json(reportPath(from, to, room))
  },
  async exportReport(role: Role, from: string, to: string, room: LaboratoryRoom, format: 'csv' | 'pdf'): Promise<Blob> {
    allow(role, ['technician', 'auditor'])
    const generation = authGeneration
    const response = await request(reportPath(from, to, room, format))
    const blob = await response.blob()
    checkGeneration(generation)
    return blob
  },
}

/** Only the signed-in technician subscribes directly. Student terminals use
 * capability-checked snapshots; no anonymous access is granted to position tables. */
export function watchPositions(room: LaboratoryRoom, onChange: () => void, onStatus: (connected: boolean) => void) {
  if (!accessToken) { onStatus(false); return () => {} }
  const client = supabaseAuth()
  const channel = client.channel(`positions-${room}-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lms_position_latest', filter: `room=eq.${room}` }, onChange)
    .subscribe(status => onStatus(status === 'SUBSCRIBED'))
  return () => { void client.removeChannel(channel) }
}
