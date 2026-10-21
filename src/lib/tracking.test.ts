import { describe, expect, it } from 'vitest'
import { batterySummary, exampleLayout, isPlottable, separateMarkers, shelfAt, simulationFrame, tagActivity, validateLayout, visiblePositions, type PositionSample } from './tracking'
import { trackingPayload } from '../../server/tracking'
import { createSeed } from './seed'
const layout = exampleLayout('V313')
const sample: PositionSample = { eventId: 'c8de972a-b051-4ac1-bf56-0f89ac564aa1', tagId: '0x01', room: 'V313', x: 1, y: 4, observedAt: '2026-10-21T08:00:00Z', receivedAt: '2026-10-21T08:00:01Z', quality: 'good', anchorCount: 4, estimatorState: 'tracking' }
describe('room layout and location semantics', () => {
  it('keeps a clearly marked example and metre coordinates', () => { expect(validateLayout(layout, 'V313')).toEqual(layout); expect(layout.example).toBe(true) })
  it('rejects overlapping shelves and out-of-room geometry', () => {
    expect(() => validateLayout({ ...layout, shelves: [layout.shelves[0], { ...layout.shelves[0], id: 'OTHER' }] }, 'V313')).toThrow('overlap')
    expect(() => validateLayout({ ...layout, shelves: [{ ...layout.shelves[0], x: 100 }] }, 'V313')).toThrow('inside')
  })
  it.each([NaN, Infinity, -1, 0, 101])('rejects unsafe room dimensions %s', width => expect(() => validateLayout({ ...layout, width }, 'V313')).toThrow())
  it('does not invent a vertical shelf level from a horizontal position', () => { expect(shelfAt(layout, sample)?.id).toBe('S-A'); expect(sample).not.toHaveProperty('level') })
  it('does not locate invalid fixes or other rooms on a shelf', () => { expect(shelfAt(layout, { ...sample, quality: 'invalid' })).toBeUndefined(); expect(shelfAt(layout, { ...sample, room: 'V302A' })).toBeUndefined() })
  it('does not plot out-of-bounds or invalid coordinates', () => { expect(isPlottable(layout, { ...sample, x: 8 })).toBe(false); expect(isPlottable(layout, { ...sample, quality: 'invalid', x: null, y: null })).toBe(false) })
  it('separates overlapping markers without changing coordinates', () => {
    const positions = ['A', 'B', 'C'].map(tagId => ({ ...sample, tagId })), before = structuredClone(positions)
    const points = separateMarkers(positions, layout)
    expect(new Set(points.map(p => `${p.dx},${p.dy}`)).size).toBe(3); expect(positions).toEqual(before)
  })
  it('makes simulation identifiers distinct from real tags', () => {
    const frame = simulationFrame(createSeed().assets.filter(a => a.room === 'V313'), layout, 1)
    expect(frame.tags.length).toBeGreaterThan(1); expect(frame.tags.every(t => t.tagId.startsWith('SIM-'))).toBe(true)
    expect(frame.positions.every(p => p.estimatorState.includes('Simulated'))).toBe(true)
  })
})

describe('wake-on-motion and battery telemetry', () => {
  const now = Date.parse(sample.observedAt)
  it('hides sleeping dots but keeps the selected sleeping tag at its original coordinates', () => {
    const sleeping = { ...sample, activityState: 'asleep' as const }, before = structuredClone(sleeping)
    expect(visiblePositions([sleeping], null, now)).toEqual([])
    expect(separateMarkers(visiblePositions([sleeping], sample.tagId, now), layout)[0].sample).toEqual(before)
    expect(shelfAt(layout, sleeping)?.id).toBe('S-A')
    expect(sleeping).toEqual(before)
  })
  it('does not turn quiet legacy or stale awake reports into sleeping tags', () => {
    expect(tagActivity(sample, now)).toBe('unknown')
    expect(tagActivity({ ...sample, activityState: 'awake' }, now + 16000)).toBe('unknown')
    expect(visiblePositions([sample], null, now)).toHaveLength(1)
    expect(tagActivity({ ...sample, activityState: 'awake' }, now + 1000)).toBe('awake')
  })
  it('keeps sleeping simulation positions and timestamps stable until motion', () => {
    const a = simulationFrame(createSeed().assets, layout, 2, now), b = simulationFrame(createSeed().assets, layout, 3, now)
    expect(a.positions[1]).toEqual(b.positions[1])
    expect(a.positions[0].x).not.toEqual(b.positions[0].x)
    expect(visiblePositions(a.positions, null, now + 2000)).toHaveLength(1)
    const sleeping = simulationFrame(createSeed().assets, layout, 30, now)
    expect(visiblePositions(sleeping.positions, null, now + 30000)).toHaveLength(0)
    expect(sleeping.positions.some(p => p.battery?.lowBattery)).toBe(true)
  })
  it('reports measured battery values without inventing a lifetime or percentage', () => {
    expect(batterySummary()).toBe('Battery not reported')
    expect(batterySummary({ voltageMv: 2380, lowBattery: true })).toBe('Low battery · 2.38 V')
    expect(batterySummary({ rawWord: 0 })).toBe('Battery reported')
  })
  const event = { version: 1, kind: 'telemetry', eventId: sample.eventId, gatewayId: 'pi-v313', tagId: sample.tagId, room: sample.room, observedAt: sample.observedAt }
  it('accepts telemetry without a new fix, strips unknown fields and preserves zero/false', () => {
    expect(trackingPayload('ingest', { ...event, activityState: 'asleep', battery: { rawWord: 0, lowBattery: false, studentId: 'private' } })).toMatchObject({ kind: 'telemetry', x: null, y: null, activityState: 'asleep', battery: { rawWord: 0, lowBattery: false } })
    expect(trackingPayload('ingest', { ...event, battery: { rawWord: 4294967295 } })).toHaveProperty('battery.rawWord', 4294967295)
  })
  it.each([{ voltageMv: -1 }, { voltageMv: 5001 }, { voltageMv: '3000' }, { chargeCycles: 1.5 }, { rawWord: 4294967296 }, { lowBattery: 'false' }, {}, []])('rejects malformed battery %j', battery => expect(() => trackingPayload('ingest', { ...event, battery })).toThrow())
  it('rejects empty telemetry and unsupported activity states', () => {
    expect(() => trackingPayload('ingest', event)).toThrow()
    expect(() => trackingPayload('ingest', { ...event, activityState: 'offline' })).toThrow()
  })
})
describe('gateway packet validation', () => {
  const packet = { ...sample, version: 1, gatewayId: 'pi-v313' }
  it('accepts the versioned gateway contract and strips unknown fields', () => { const clean = trackingPayload('ingest', { ...packet, studentId: 'MUST-NOT-STORE' }); expect(clean).not.toHaveProperty('studentId'); expect(clean).not.toHaveProperty('receivedAt') })
  it.each([{ x: NaN }, { x: Infinity }, { anchorCount: 1.5 }, { observedAt: '2026-10-21 08:00' }, { eventId: 'not-uuid' }, { quality: 'great' }, { version: 2 }])('rejects malformed packet %j', change => expect(() => trackingPayload('ingest', { ...packet, ...change })).toThrow())
  it('accepts invalid-fix reports only with null coordinates', () => { expect(() => trackingPayload('ingest', { ...packet, quality: 'invalid' })).toThrow(); expect(trackingPayload('ingest', { ...packet, quality: 'invalid', x: null, y: null })).toHaveProperty('quality', 'invalid') })
  it('rejects registering simulation tags', () => expect(() => trackingPayload('tag', { room: 'V313', tagId: 'SIM-001', assetId: 'OSC-001' })).toThrow())
  it('validates all storage assignments', () => { expect(() => trackingPayload('tag', { room: 'V313', tagId: '0x01', assetId: 'OSC-001', shelfId: 'A', level: 0, slot: 1 })).toThrow() })
})
