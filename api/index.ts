import type { IncomingMessage, ServerResponse } from 'node:http'
import { database, rpc, technician } from '../server/database.js'
import { ApiError, checkOrigin, cookieToken, json, photoPayload, readJson, setTerminalCookie, textField } from '../server/http.js'
import { reportCsv, reportPdf } from '../server/reports.js'
import { codeForStatus, logRequest, newRequestId, versionInfo } from '../server/diagnostics.js'
import { trackingPayload, trackingRoom } from '../server/tracking.js'
import { CATEGORIES, CONDITIONS, LABORATORIES, LIABILITY_STATUSES, BORROWER_CODE_MESSAGE, dueFromClassEnd, inclusiveDateRange, isValidBorrowerCode, normalizeBorrowerCode, publicUsage, type Usage, type ReportRow } from '../src/lib/domain.js'

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  const requestId = newRequestId(), started = Date.now()
  let errorCode: string | undefined, dbCode: string | undefined
  res.setHeader('X-Request-Id', requestId)
  res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin')
  const url = new URL(req.url ?? '/api', `http://${req.headers.host ?? 'localhost'}`)
  const path = url.searchParams.get('route')?.replace(/^\/+/, '') ?? url.pathname.replace(/^\/api\/?/, '')
  const method = req.method ?? 'GET', token = cookieToken(req)
  const student = () => database()
  const closeTerminal = async () => {
    if (!token) return
    try { await rpc(student(), 'lms_close_terminal', { p_terminal_token: token }) }
    catch (error) { if (!(error instanceof ApiError) || error.code !== 'TERMINAL_LOCKED') throw error }
  }
  const requireTerminal = async () => {
    if (!token) throw new ApiError(401, 'Ask a technician to unlock this laboratory terminal.', 'TERMINAL_LOCKED')
    await rpc(student(), 'lms_terminal_status', { p_terminal_token: token })
  }
  try {
    if (!['GET', 'POST', 'DELETE'].includes(method)) { res.setHeader('Allow', 'GET, POST, DELETE'); throw new ApiError(405, 'This request method is not supported.') }
    if (method !== 'GET' && path !== 'tracking/ingest') checkOrigin(req)
    if (path === 'health' && method === 'GET') return json(res, ...await health(req, requestId))
    if (path === 'tracking/ingest' && method === 'POST') {
      const match = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')
      if (!match) throw new ApiError(401, 'A gateway credential is required.')
      const payload = trackingPayload('ingest', await readJson(req))
      return json(res, 200, await rpc(database(), 'lms_tracking', { p_action: 'ingest', p_payload: payload, p_gateway_token: match[1] }))
    }
    if (path === 'session') {
      if (method === 'GET') {
        if (!token) return json(res, 200, { unlocked: false })
        try { return json(res, 200, await rpc(student(), 'lms_terminal_status', { p_terminal_token: token })) }
        catch (error) { if (!(error instanceof ApiError) || error.code !== 'TERMINAL_LOCKED') throw error; setTerminalCookie(req, res, ''); return json(res, 200, { unlocked: false }) }
      }
      if (method === 'POST') {
        const client = await technician(req)
        const session = await rpc<{ token: string; expiresAt: string }>(client, 'lms_open_terminal')
        await closeTerminal()
        setTerminalCookie(req, res, session.token)
        return json(res, 200, { unlocked: true, expiresAt: session.expiresAt })
      }
      await closeTerminal()
      setTerminalCookie(req, res, ''); return json(res, 200, { unlocked: false })
    }
    if (!token) throw new ApiError(401, 'Ask a technician to unlock this laboratory terminal.', 'TERMINAL_LOCKED')
    if (path === 'tracking' && method === 'GET') {
      return json(res, 200, await rpc(student(), 'lms_tracking', { p_action: 'snapshot', p_payload: { room: trackingRoom(url.searchParams.get('room')) }, p_terminal_token: token }))
    }
    if (['tracking/layout', 'tracking/tag', 'tracking/gateway'].includes(path) && method === 'POST') {
      await requireTerminal()
      const action = path.slice('tracking/'.length), payload = trackingPayload(action, await readJson(req))
      return json(res, 200, await rpc(await technician(req), 'lms_tracking', { p_action: action, p_payload: payload }))
    }
    if (path === 'assets' && method === 'GET') return json(res, 200, await rpc(student(), 'lms_assets', { p_terminal_token: token }))
    if (path === 'history' && method === 'GET') {
      const id = url.searchParams.get('assetId')
      if (url.searchParams.get('private') === '1') {
        await requireTerminal(); return json(res, 200, await rpc(await technician(req), 'lms_technician_history', { p_asset_id: id }))
      }
      const history = await rpc<Usage[]>(student(), 'lms_history', { p_terminal_token: token, p_asset_id: id })
      return json(res, 200, history.map(publicUsage))
    }
    if (path.startsWith('photos/') && method === 'GET') {
      const id = textField(decodeURIComponent(path.slice('photos/'.length)), 'Asset ID', 100)
      const data = await rpc<string | null>(student(), 'lms_photo', { p_terminal_token: token, p_asset_id: id })
      if (!data) throw new ApiError(404, 'This equipment does not have a photo.')
      const match = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(data)
      if (!match) throw new ApiError(500, 'The equipment photo could not be loaded.')
      res.setHeader('Content-Type', `image/${match[1]}`); return res.end(Buffer.from(match[2], 'base64'))
    }
    if (path === 'reports' && method === 'GET') {
      await requireTerminal()
      const from = textField(url.searchParams.get('from'), 'Start date', 10), to = textField(url.searchParams.get('to'), 'End date', 10)
      try { inclusiveDateRange(from, to) } catch { throw new ApiError(400, 'Choose a valid reporting date range.') }
      const room = url.searchParams.get('room')
      if (!LABORATORIES.includes(room as typeof LABORATORIES[number])) throw new ApiError(400, 'Choose V313 or V302A.')
      const format = url.searchParams.get('format')
      if (format && !['csv', 'pdf'].includes(format)) throw new ApiError(400, 'Choose CSV or PDF export.')
      const rows = await rpc<ReportRow[]>(await technician(req), 'lms_reports', { p_from: from, p_to: to, p_room: room })
      if (!format) return json(res, 200, rows)
      res.setHeader('Content-Disposition', `attachment; filename="LMS_${room}_Utilization_${from}_${to}.${format}"`)
      res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf')
      return res.end(format === 'csv' ? reportCsv(rows) : await reportPdf(rows, from, to, room!))
    }
    if (path === 'assets' && method === 'DELETE') {
      await requireTerminal(); await rpc(await technician(req), 'lms_delete_asset', { p_asset_id: textField(url.searchParams.get('assetId'), 'Asset ID', 100) })
      return json(res, 200, { ok: true })
    }
    if (method === 'POST') {
      const body = await readJson(req)
      if (path === 'checkout') {
        if (!CATEGORIES.includes(body.category as typeof CATEGORIES[number])) throw new ApiError(400, 'Choose a valid usage category.')
        if (typeof body.borrowerCode !== 'string' || !isValidBorrowerCode(body.borrowerCode)) throw new ApiError(400, BORROWER_CODE_MESSAGE)
        if (body.acknowledged !== true) throw new ApiError(400, 'Read and accept the borrowing agreement before checkout.')
        // Only Instructional use is tied to a class, so only it needs the class end time (and a due time).
        const instructional = body.category === 'Instructional'
        const due = instructional && typeof body.classEndsAt === 'string' ? dueFromClassEnd(body.classEndsAt) : null
        if (instructional && !due) throw new ApiError(400, 'Enter the time your class ends.')
        if (due && due.getTime() <= Date.now()) throw new ApiError(400, 'Equipment is due 15 minutes before your class ends. Choose a class end time at least 15 minutes from now.')
        await rpc(student(), 'lms_checkout', { p_terminal_token: token, p_asset_id: textField(body.assetId, 'Asset ID', 100), p_student_id: normalizeBorrowerCode(body.borrowerCode), p_category: body.category, p_due_at: due ? due.toISOString() : null, p_acknowledged: true })
      } else if (path === 'return') {
        if (typeof body.hours !== 'number' || !Number.isFinite(body.hours) || body.hours <= 0 || body.hours > 1_000_000) throw new ApiError(400, 'Utilized hours must be a positive number up to 1,000,000.')
        // Students do not grade the condition (technician feedback F-2): only a signed-in technician may record it with the return.
        const inspected = body.condition !== undefined && body.condition !== null
        if (inspected && !CONDITIONS.includes(body.condition as typeof CONDITIONS[number])) throw new ApiError(400, 'Choose a valid return condition.')
        const client = inspected ? (await requireTerminal(), await technician(req)) : student()
        await rpc(client, 'lms_return', { p_terminal_token: token, p_asset_id: textField(body.assetId, 'Asset ID', 100), p_hours: body.hours, p_condition: inspected ? body.condition : null, p_remarks: textField(body.remarks, 'Condition remarks') })
      } else {
        await requireTerminal(); const client = await technician(req)
        if (path === 'assets') {
          if (!body.asset || typeof body.asset !== 'object' || Array.isArray(body.asset)) throw new ApiError(400, 'Equipment details are required.')
          const asset = body.asset as Record<string, unknown>, photo = photoPayload(asset)
          await rpc(client, 'lms_save_asset', { p_asset: asset, p_photo_action: photo.action, p_photo_data: photo.data })
        } else if (path === 'inspect') {
          if (typeof body.usageId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.usageId)) throw new ApiError(400, 'Choose a returned checkout to inspect.')
          if (!CONDITIONS.includes(body.condition as typeof CONDITIONS[number])) throw new ApiError(400, 'Choose a valid physical condition.')
          if (!LIABILITY_STATUSES.includes(body.liability as typeof LIABILITY_STATUSES[number])) throw new ApiError(400, 'Choose a valid replacement or reimbursement status.')
          const notes = body.notes === undefined || body.notes === null ? '' : body.notes
          if (typeof notes !== 'string' || notes.length > 2000) throw new ApiError(400, 'Notes for the student must be 2000 characters or fewer.')
          await rpc(client, 'lms_inspect_return', { p_usage_id: body.usageId, p_condition: body.condition, p_liability: body.liability, p_notes: notes })
        } else if (path === 'calibration/send') {
          await rpc(client, 'lms_send_calibration', { p_asset_id: textField(body.assetId, 'Asset ID', 100), p_transit_start: textField(body.transitStart, 'Transit start', 10), p_estimated_return: textField(body.estimatedReturn, 'Estimated return', 10) })
        } else if (path === 'calibration/complete') {
          await rpc(client, 'lms_complete_calibration', { p_asset_id: textField(body.assetId, 'Asset ID', 100), p_calibration_date: textField(body.calibrationDate, 'Calibration date', 10) })
        } else throw new ApiError(404, 'This laboratory action could not be found.')
      }
      return json(res, 200, { ok: true })
    }
    throw new ApiError(404, 'This laboratory action could not be found.')
  } catch (error) {
    if (error instanceof ApiError) {
      errorCode = error.code ?? codeForStatus(error.status); dbCode = error.dbCode
      return json(res, error.status, { error: error.message, code: errorCode, requestId })
    }
    errorCode = 'INTERNAL'; dbCode = error instanceof Error ? error.name : undefined
    return json(res, 500, { error: 'The laboratory request could not be completed. Please try again.', code: errorCode, requestId })
  } finally {
    logRequest({ requestId, method, route: path || '/', status: res.statusCode, ms: Date.now() - started, code: errorCode, dbCode, vercelId: req.headers['x-vercel-id'] as string | undefined })
  }
}

/** Public health check: no data, no secrets. Reached from the sign-in screen, the status bar and the Diagnostics page. */
async function health(req: IncomingMessage, requestId: string): Promise<[number, unknown]> {
  const configured = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY)
  const checks: { name: string; ok: boolean; ms?: number; code?: string; detail: string }[] = [
    { name: 'config', ok: configured, code: configured ? undefined : 'CONFIG_MISSING', detail: configured ? 'Supabase URL and publishable key are set.' : 'SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY is missing.' },
  ]
  if (configured) {
    const t0 = Date.now()
    try {
      // A dummy terminal token must be refused with TERMINAL_LOCKED: that proves the database, the RPC and its grants all answer.
      await rpc(database(), 'lms_terminal_status', { p_terminal_token: '0'.repeat(64) })
      checks.push({ name: 'database', ok: false, ms: Date.now() - t0, code: 'DB_ERROR', detail: 'The dummy terminal token was accepted; check lms_terminal_status.' })
    } catch (error) {
      const ok = error instanceof ApiError && error.code === 'TERMINAL_LOCKED'
      const code = ok ? undefined : error instanceof ApiError ? error.code ?? codeForStatus(error.status) : 'INTERNAL'
      checks.push({ name: 'database', ok, ms: Date.now() - t0, code, detail: ok ? 'Supabase answered and the terminal gate refused a dummy token as expected.' : `Database check failed${error instanceof ApiError && error.dbCode ? ` (SQLSTATE ${error.dbCode})` : ''}.` })
    }
  }
  const ok = checks.every(check => check.ok)
  return [ok ? 200 : 503, { status: ok ? 'ok' : 'down', time: new Date().toISOString(), requestId, version: versionInfo(req), checks }]
}
