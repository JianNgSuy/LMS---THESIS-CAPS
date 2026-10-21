import type { Asset, LaboratoryRoom } from './domain'

export interface Shelf { id: string; label: string; x: number; y: number; width: number; depth: number; levels: number; slots: number }
export interface RoomLayout { version: 1; room: LaboratoryRoom; width: number; height: number; example: boolean; shelves: Shelf[] }
export interface TagBinding { tagId: string; assetId: string; room: LaboratoryRoom; shelfId: string | null; level: number | null; slot: number | null }
export type ActivityState = 'awake' | 'asleep' | 'unknown'
export interface TagBattery { voltageMv?: number; lowBattery?: boolean; alarm?: boolean; chargeCycles?: number; rawWord?: number }
export interface PositionSample { eventId: string; tagId: string; room: LaboratoryRoom; x: number | null; y: number | null; observedAt: string; receivedAt: string; quality: 'good' | 'degraded' | 'invalid'; anchorCount: number; estimatorState: string; positionObservedAt?: string | null; activityState?: ActivityState; activityObservedAt?: string | null; battery?: TagBattery | null; batteryObservedAt?: string | null }
export interface TrackingSnapshot { layout: RoomLayout; tags: TagBinding[]; positions: PositionSample[] }
/** Silence never establishes sleep. Old awake reports become unknown, not asleep. */
export function tagActivity(p?: PositionSample, now = Date.now()): ActivityState {
  if (p?.activityState === 'asleep') return 'asleep'
  if (p?.activityState === 'awake' && now - Date.parse(p.activityObservedAt ?? p.observedAt) <= 15000) return 'awake'
  return 'unknown'
}
export function visiblePositions(positions: PositionSample[], selectedTag: string | null, now = Date.now()) {
  return positions.filter(p => tagActivity(p, now) !== 'asleep' || p.tagId === selectedTag)
}
export function batterySummary(battery?: TagBattery | null) {
  if (!battery) return 'Battery not reported'
  const voltage = battery.voltageMv == null ? '' : `${(battery.voltageMv / 1000).toFixed(2)} V`
  const state = battery.lowBattery ? 'Low battery' : battery.alarm ? 'Battery alarm' : battery.lowBattery === false ? 'Battery OK' : 'Battery reported'
  return [state, voltage].filter(Boolean).join(' · ')
}
export function exampleLayout(room: LaboratoryRoom): RoomLayout {
  return { version: 1, room, width: 5, height: 5, example: true, shelves: [
    { id: 'S-A', label: 'Shelf A', x: .35, y: 3.85, width: 1.85, depth: .65, levels: 3, slots: 3 },
    { id: 'S-B', label: 'Shelf B', x: 2.8, y: 3.85, width: 1.85, depth: .65, levels: 3, slots: 3 },
    { id: 'S-C', label: 'Shelf C', x: .35, y: .7, width: .65, depth: 2.3, levels: 3, slots: 3 },
  ] }
}
export function validateLayout(value: unknown, room: LaboratoryRoom): RoomLayout {
  if (!value || typeof value !== 'object') throw new Error('A room layout is required.')
  const v = value as RoomLayout
  if (v.version !== 1 || v.room !== room || typeof v.example !== 'boolean') throw new Error('The layout version or room is invalid.')
  if (![v.width, v.height].every(n => Number.isFinite(n) && n >= 1 && n <= 100)) throw new Error('Room dimensions must be between 1 and 100 metres.')
  if (!Array.isArray(v.shelves) || v.shelves.length > 50) throw new Error('A room can contain up to 50 shelves.')
  const ids = new Set<string>()
  for (const s of v.shelves) {
    if (!s || typeof s.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(s.id) || ids.has(s.id)) throw new Error('Use unique shelf IDs with letters, numbers, underscores or hyphens.')
    ids.add(s.id)
    if (typeof s.label !== 'string' || !s.label.trim() || s.label.length > 80) throw new Error('Each shelf needs a label of up to 80 characters.')
    if (![s.x, s.y, s.width, s.depth].every(Number.isFinite) || s.x < 0 || s.y < 0 || s.width <= 0 || s.depth <= 0 || s.x + s.width > v.width || s.y + s.depth > v.height) throw new Error('Every shelf must fit inside the room.')
    if (![s.levels, s.slots].every(n => Number.isInteger(n) && n >= 1 && n <= 12)) throw new Error('Use between 1 and 12 levels and slots per shelf.')
  }
  for (let i = 0; i < v.shelves.length; i++) for (const b of v.shelves.slice(i + 1)) {
    const a = v.shelves[i]
    if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.depth && a.y + a.depth > b.y) throw new Error('Shelf footprints cannot overlap.')
  }
  return { version: 1, room, width: v.width, height: v.height, example: v.example, shelves: v.shelves.map(s => ({ id: s.id, label: s.label.trim(), x: s.x, y: s.y, width: s.width, depth: s.depth, levels: s.levels, slots: s.slots })) }
}
export function shelfAt(layout: RoomLayout, position?: PositionSample): Shelf | undefined {
  if (!position || position.room !== layout.room || position.quality === 'invalid' || position.x === null || position.y === null) return
  const { x, y } = position
  return layout.shelves.find(s => x >= s.x && x <= s.x + s.width && y >= s.y && y <= s.y + s.depth)
}
export function isPlottable(layout: RoomLayout, p: PositionSample) {
  return p.room === layout.room && p.quality !== 'invalid' && p.x !== null && p.y !== null && p.x >= 0 && p.y >= 0 && p.x <= layout.width && p.y <= layout.height
}
/** A visual offset only; original coordinates remain unchanged and have a leader line. */
export function separateMarkers(positions: PositionSample[], layout: RoomLayout) {
  const valid = positions.filter(p => isPlottable(layout, p)).sort((a, b) => a.tagId.localeCompare(b.tagId))
  const used = new Set<string>(), points: { sample: PositionSample; dx: number; dy: number }[] = []
  for (const p of valid) {
    let dx = 0, dy = 0
    for (let attempt = 0; attempt < 100; attempt++) {
      const key = `${Math.round((p.x! + dx) / .45)},${Math.round((p.y! + dy) / .45)}`
      if (!used.has(key)) { used.add(key); break }
      const radius = .55 * (1 + Math.floor(attempt / 8)), angle = attempt * Math.PI / 4
      dx = Math.cos(angle) * radius; dy = Math.sin(angle) * radius
    }
    points.push({ sample: p, dx, dy })
  }
  return points
}
export function simulationFrame(assets: Asset[], layout: RoomLayout, tick: number, startedAt = Date.now() - tick * 1000): TrackingSnapshot {
  const tags: TagBinding[] = assets.slice(0, 8).map((a, i) => {
    const shelf = layout.shelves[i % Math.max(1, layout.shelves.length)]
    return { tagId: `SIM-${String(i + 1).padStart(3, '0')}`, assetId: a.id, room: layout.room, shelfId: shelf?.id ?? null, level: shelf ? Math.min(shelf.levels, 1 + i % 3) : null, slot: shelf ? Math.min(shelf.slots, 1 + Math.floor(i / 3) % 3) : null }
  })
  const positions = tags.map((t, i): PositionSample => {
    const shelf = layout.shelves.find(s => s.id === t.shelfId)
    let x = shelf ? shelf.x + shelf.width / 2 : layout.width / 2, y = shelf ? shelf.y + shelf.depth / 2 : layout.height / 2
    const awake = i === 0 && tick % 40 < 24
    if (awake) { x = layout.width * (.3 + .38 * Math.sin((tick % 40) / 24 * Math.PI)); y = layout.height * (.27 + .27 * (tick % 24) / 24) }
    const lastTick = i === 0 ? Math.floor(tick / 40) * 40 + Math.min(tick % 40, 24) : 0
    const time = new Date(startedAt + lastTick * 1000).toISOString()
    return { eventId: `sim-${lastTick}-${t.tagId}`, tagId: t.tagId, room: layout.room, x, y, observedAt: time, receivedAt: time, positionObservedAt: time, quality: i === 4 ? 'degraded' : 'good', anchorCount: i === 4 ? 3 : 4, estimatorState: 'Simulated EKF output', activityState: awake ? 'awake' : 'asleep', activityObservedAt: time, battery: { voltageMv: i === 4 ? 2380 : 3020 - i * 35, lowBattery: i === 4, alarm: i === 4, chargeCycles: 15000 + i * 670 }, batteryObservedAt: time }
  })
  return { layout, tags, positions }
}
