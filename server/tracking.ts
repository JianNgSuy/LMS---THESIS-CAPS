import { ApiError } from './http.js'
import type { LaboratoryRoom } from '../src/lib/domain.js'
import { validateLayout, type TagBattery } from '../src/lib/tracking.js'

function batteryPayload(value: unknown): TagBattery | null {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, 'Use a battery telemetry object.')
  const source = value as Record<string, unknown>, battery: Record<string, number | boolean> = {}
  for (const key of ['voltageMv', 'chargeCycles', 'rawWord']) {
    if (source[key] === undefined) continue
    const n = source[key]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > (key === 'voltageMv' ? 5000 : 4294967295)) throw new ApiError(400, `Invalid battery ${key}.`)
    battery[key] = n
  }
  for (const key of ['lowBattery', 'alarm']) {
    if (source[key] === undefined) continue
    if (typeof source[key] !== 'boolean') throw new ApiError(400, `Invalid battery ${key}.`)
    battery[key] = source[key]
  }
  if (!Object.keys(battery).length) throw new ApiError(400, 'Provide at least one measured battery field.')
  return battery as TagBattery
}

export function trackingRoom(value: unknown): LaboratoryRoom {
  if (value !== 'V313' && value !== 'V302A') throw new ApiError(400, 'Choose V313 or V302A.')
  return value
}
const identifier = (value: unknown, label: string, pattern = /^[A-Za-z0-9_.:-]{1,64}$/) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ApiError(400, `Enter a valid ${label}.`)
  return value
}
export function trackingPayload(action: string, body: Record<string, unknown>) {
  const room = trackingRoom(body.room)
  if (action === 'layout') {
    try { return { room, layout: validateLayout(body.layout, room) } }
    catch (e) { throw new ApiError(400, e instanceof Error ? e.message : 'Invalid layout.') }
  }
  if (action === 'gateway') return { room, gatewayId: identifier(body.gatewayId, 'gateway ID', /^[A-Za-z0-9_-]{1,64}$/) }
  if (action === 'tag') {
    const tagId = identifier(body.tagId, 'tag ID')
    if (tagId.startsWith('SIM-')) throw new ApiError(400, 'Simulation tags cannot be registered as real tags.')
    if (typeof body.assetId !== 'string' || !body.assetId.trim() || body.assetId.length > 100) throw new ApiError(400, 'Choose an equipment asset.')
    const shelfId = body.shelfId == null || body.shelfId === '' ? null : identifier(body.shelfId, 'shelf ID', /^[A-Za-z0-9_-]{1,32}$/)
    if (shelfId && ![body.level, body.slot].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 12)) throw new ApiError(400, 'Choose a level and slot from 1 to 12.')
    return { room, tagId, assetId: body.assetId, shelfId, level: shelfId ? body.level : null, slot: shelfId ? body.slot : null }
  }
  if (action !== 'ingest') throw new ApiError(404, 'Unknown tracking action.')
  const tagId = identifier(body.tagId, 'tag ID'), gatewayId = identifier(body.gatewayId, 'gateway ID', /^[A-Za-z0-9_-]{1,64}$/)
  if (body.version !== 1 || typeof body.eventId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.eventId)) throw new ApiError(400, 'Use version 1 and a UUID event ID.')
  const kind = body.kind ?? 'position', activityState = body.activityState ?? null, battery = batteryPayload(body.battery)
  if (kind !== 'position' && kind !== 'telemetry') throw new ApiError(400, 'Use position or telemetry event kind.')
  if (activityState !== null && !['awake', 'asleep', 'unknown'].includes(activityState as string)) throw new ApiError(400, 'Use awake, asleep or unknown activity state.')
  if (kind === 'telemetry' && activityState === null && battery === null) throw new ApiError(400, 'Telemetry needs an activity state or battery reading.')
  if (typeof body.observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(body.observedAt) || !Number.isFinite(Date.parse(body.observedAt))) throw new ApiError(400, 'Use an ISO timestamp with a timezone.')
  const event = { version: 1, kind, eventId: body.eventId, room, tagId, gatewayId, observedAt: body.observedAt, activityState, battery }
  if (kind === 'telemetry') return { ...event, x: null, y: null, quality: 'invalid', anchorCount: 0, estimatorState: 'telemetry_only' }
  if (!['good', 'degraded', 'invalid'].includes(body.quality as string)) throw new ApiError(400, 'Use good, degraded or invalid quality.')
  if (body.quality === 'invalid' ? body.x !== null || body.y !== null : ![body.x, body.y].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 100000)) throw new ApiError(400, 'Use finite metre coordinates, or null coordinates for an invalid fix.')
  if (typeof body.anchorCount !== 'number' || !Number.isInteger(body.anchorCount) || body.anchorCount < 0 || body.anchorCount > 32) throw new ApiError(400, 'Use an anchor count from 0 to 32.')
  if (typeof body.estimatorState !== 'string' || !body.estimatorState.trim() || body.estimatorState.length > 100) throw new ApiError(400, 'Provide the estimator state.')
  return { ...event, x: body.x, y: body.y, quality: body.quality, anchorCount: body.anchorCount, estimatorState: body.estimatorState }
}
