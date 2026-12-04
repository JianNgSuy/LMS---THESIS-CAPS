import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_ASSET_PHOTO_DATA_URL_LENGTH, DEFAULT_RETURN_REMARKS, DEFAULT_STUDENT_RETURN_REMARKS, returnRemarks, awaitingInspection, classEndToday, dueFromClassEnd, hasOutstandingLiability, isOverdue, publicUsage, type TechnicianUsage, isValidBorrowerCode, addDaysISO, calibrationDueDate, durationToHours, formatDuration, REPORT_COLUMNS, buildReportRows, categoryTotals, inclusiveDateRange, lifecycleFlags, localDateISO, maxReturnHours, parseLocalDate, reportToCsv, type Asset, type LaboratoryRoom, type Usage } from './domain'
import { MockService } from './mock-service'
import { createSeed } from './seed'

const now = new Date(2026, 9, 14, 12)
const asset: Asset = {
  id: 'TEST-001', name: 'Oscilloscope', model: 'DS1054Z', manufacturer: 'Rigol', serial: 'SERIAL-001', room: 'V313', purchasedOn: '2021-10-14', lastCalibratedOn: '2023-10-14', status: 'Available', condition: 'Serviceable / Good', remarks: 'Calibration review due.',
}

afterEach(() => vi.unstubAllGlobals())

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nMAAAAAASUVORK5CYII='

describe('calendar rules and utilization reports', () => {
  it('raises lifecycle alerts on the exact local anniversary, not a day before', () => {
    expect(lifecycleFlags(asset, new Date(2026, 9, 13, 23, 59))).toEqual({ calibrationDue: false, replacementRecommended: false })
    expect(lifecycleFlags(asset, now)).toEqual({ calibrationDue: true, replacementRecommended: true })
  })

  it('uses February 28 for a leap-day anniversary in a non-leap year', () => {
    expect(lifecycleFlags({ ...asset, lastCalibratedOn: '2024-02-29' }, new Date(2027, 1, 27)).calibrationDue).toBe(false)
    expect(lifecycleFlags({ ...asset, lastCalibratedOn: '2024-02-29' }, new Date(2027, 1, 28)).calibrationDue).toBe(true)
  })

  it('keeps calendar dates local and rejects invalid or reversed ranges', () => {
    expect(localDateISO(parseLocalDate('2026-10-14'))).toBe('2026-10-14')
    expect(() => parseLocalDate('2026-02-30')).toThrow()
    expect(() => inclusiveDateRange('2026-10-15', '2026-10-14')).toThrow()
  })

  it('counts only returned sessions within both inclusive endpoints', () => {
    const make = (id: string, returnedAt?: string): Usage => ({ id, assetId: asset.id, category: 'Instructional', checkedOutAt: new Date(2026, 8, 1, 10).toISOString(), returnedAt, hours: 2.5, condition: 'Serviceable / Good', remarks: 'Session complete.' })
    const history = [make('first', new Date(2026, 9, 1, 0).toISOString()), make('last', new Date(2026, 9, 14, 23, 59, 59).toISOString()), make('outside', new Date(2026, 9, 15, 0).toISOString()), make('active')]
    expect(categoryTotals(history, '2026-10-01', '2026-10-14')).toEqual({ Instructional: 5, 'Thesis/Research': 0, Others: 0, total: 5 })
  })

  it('produces exactly five report fields and safely quotes CSV notes', () => {
    const rows = buildReportRows([{ ...asset, remarks: '=HYPERLINK("malicious")\nnew line' }], [], '2026-10-01', '2026-10-14')
    expect(Object.keys(rows[0])).toEqual([...REPORT_COLUMNS])
    expect(rows[0]['Hours Utilized']).toContain('Instructional: 0 h; Thesis/Research: 0 h; Others: 0 h')
    expect(reportToCsv(rows)).toContain('"\'=HYPERLINK(""malicious"")\nnew line"')
    expect(reportToCsv(rows).split('\r\n')[0]).toBe('\uFEFF"Unit","Date Purchased","Hours Utilized","Remarks","Condition"')
  })
})

describe('mock API role boundaries and state transitions', () => {
  it('projects all borrower identities out of student and auditor responses', async () => {
    const service = new MockService(false, () => now)
    for (const role of ['student', 'auditor'] as const) {
      const history = await service.listHistory(role)
      expect(history.length).toBeGreaterThan(0)
      expect(JSON.stringify(history)).not.toContain('borrowerId')
      expect(JSON.stringify(history)).not.toContain('DEMO-2024')
    }
    expect((await service.listHistory('technician'))[0]).toHaveProperty('borrowerId')
  })

  it('records checkout, rejects double borrowing, and adds categorized hours on return', async () => {
    let clock = now
    const service = new MockService(false, () => clock)
    const available = (await service.listAssets('student')).find((entry) => entry.status === 'Available')!
    const initial = categoryTotals((await service.listHistory('student', available.id)))
    await service.checkout('student', { assetId: available.id, borrowerId: 'PRIV26', category: 'Thesis/Research' })
    clock = new Date(now.getTime() + 3 * 3_600_000)
    expect((await service.listAssets('student')).find((entry) => entry.id === available.id)?.status).toBe('In Use')
    await expect(service.checkout('student', { assetId: available.id, borrowerId: 'SECND2', category: 'Others' })).rejects.toThrow('Only available')
    await service.returnAsset('student', { assetId: available.id, hours: 2.75, condition: 'Minor Wear', remarks: 'Probe jacket has minor wear.' })
    const history = await service.listHistory('student', available.id)
    expect(JSON.stringify(history)).not.toContain('PRIVATE-123')
    expect(categoryTotals(history)['Thesis/Research']).toBe(initial['Thesis/Research'] + 2.75)
    expect((await service.listAssets('student')).find((entry) => entry.id === available.id)?.status).toBe('Available')
    expect((await service.listHistory('technician', available.id)).at(-1)).toMatchObject({ borrowerId: 'PRIV26', checkedOutAt: now.toISOString(), returnedAt: clock.toISOString() })
  })

  it('rejects unauthorized writes and report access before changing state', async () => {
    const service = new MockService(false, () => now)
    const assets = await service.listAssets('auditor')
    await expect(service.checkout('auditor', { assetId: assets[0].id, borrowerId: '123', category: 'Others' })).rejects.toThrow('role')
    await expect(service.saveAsset('student', asset)).rejects.toThrow('role')
    await expect(service.deleteAsset('auditor', assets[0].id)).rejects.toThrow('role')
    await expect(service.reports('student', '2026-10-01', '2026-10-14')).rejects.toThrow('role')
    expect(await service.listAssets('auditor')).toEqual(assets)
  })

  it('caps returned hours at the time since checkout plus the 0.25 h allowance (TC-18)', async () => {
    expect(maxReturnHours(now.toISOString(), now)).toBe(0.25)
    expect(maxReturnHours(now.toISOString(), new Date(now.getTime() + 2 * 3_600_000))).toBe(2.25)
    expect(maxReturnHours(now.toISOString(), new Date(now.getTime() - 3_600_000))).toBe(0)
    let clock = now
    const service = new MockService(false, () => clock)
    const available = (await service.listAssets('student')).find((entry) => entry.status === 'Available')!
    await service.checkout('student', { assetId: available.id, borrowerId: 'H4RS35', category: 'Instructional' })
    clock = new Date(now.getTime() + 90 * 60_000)
    await expect(service.returnAsset('student', { assetId: available.id, hours: 1_000_000, condition: 'Serviceable / Good', remarks: 'Too many hours.' })).rejects.toThrow('at most 1.75 h')
    await expect(service.returnAsset('student', { assetId: available.id, hours: 1.76, condition: 'Serviceable / Good', remarks: 'Just over.' })).rejects.toThrow('cannot exceed')
    await service.returnAsset('student', { assetId: available.id, hours: 1.75, condition: 'Serviceable / Good', remarks: 'Exactly at the limit.' })
    expect((await service.listAssets('student')).find((entry) => entry.id === available.id)?.status).toBe('Available')
  })

  it('validates missing identities, positive finite hours and duplicate serialized equipment', async () => {
    const service = new MockService(false, () => now)
    const assets = await service.listAssets('technician')
    await expect(service.checkout('student', { assetId: assets[0].id, borrowerId: ' ', category: 'Instructional' })).rejects.toThrow('valid borrower code')
    const active = assets.find((entry) => entry.status === 'In Use')!
    for (const hours of [0, -2, Infinity, NaN]) await expect(service.returnAsset('student', { assetId: active.id, hours, condition: 'Serviceable / Good', remarks: 'Good.' })).rejects.toThrow('positive')
    await expect(service.saveAsset('technician', { ...asset, serial: assets[0].serial })).rejects.toThrow('serial number')
  })

  it('reserves deleted IDs referenced by permanent history and rejects case variants', async () => {
    const service = new MockService(false, () => now)
    const original = (await service.listAssets('technician')).find((entry) => entry.status === 'Available')!
    const originalHistory = await service.listHistory('technician', original.id)
    expect(originalHistory.length).toBeGreaterThan(0)
    await expect(service.saveAsset('technician', { ...original, id: original.id.toLowerCase(), serial: 'NEW-SERIAL-A' })).rejects.toThrow('Asset ID already')
    await service.deleteAsset('technician', original.id)
    for (const id of [original.id, original.id.toLowerCase()]) {
      await expect(service.saveAsset('technician', { ...original, id, serial: 'DIFFERENT-SERIAL' })).rejects.toThrow('permanent usage history')
    }
    expect(await service.listHistory('technician', original.id)).toEqual(originalHistory)
    expect((await service.listAssets('technician')).some((entry) => entry.id.toLowerCase() === original.id.toLowerCase())).toBe(false)
  })

  it('requires return dates, manages calibration transitions, and rejects invalid date order', async () => {
    const service = new MockService(false, () => now)
    const flagged = (await service.listAssets('technician')).find((entry) => entry.status === 'Available' && lifecycleFlags(entry, now).calibrationDue)!
    await service.saveAsset('technician', { ...flagged, room: 'V302A' })
    await expect(service.sendForCalibration('technician', { assetId: flagged.id, transitStart: '2026-10-14', estimatedReturn: '' })).rejects.toThrow()
    await expect(service.sendForCalibration('technician', { assetId: flagged.id, transitStart: '2026-10-14', estimatedReturn: '2026-10-13' })).rejects.toThrow()
    await service.sendForCalibration('technician', { assetId: flagged.id, transitStart: '2026-10-14', estimatedReturn: '2026-10-21' })
    expect((await service.listAssets('student')).find((entry) => entry.id === flagged.id)).toMatchObject({ status: 'In Transit / Out for Calibration', estimatedReturn: '2026-10-21' })
    await service.completeCalibration('technician', flagged.id, '2026-10-14')
    const returned = (await service.listAssets('student')).find((entry) => entry.id === flagged.id)!
    expect(returned).toMatchObject({ status: 'Available', lastCalibratedOn: '2026-10-14' })
    expect(returned.remarks).toBe('Calibration completed 2026-10-14. Returned to V302A.')
    expect(returned.estimatedReturn).toBeUndefined()
    expect(lifecycleFlags(returned, now).calibrationDue).toBe(false)
  })

  it('seeds ten unique serialized assets with every requested state and lifecycle condition', () => {
    const seed = createSeed(now)
    expect(seed.assets).toHaveLength(10)
    expect(new Set(seed.assets.map((entry) => entry.id)).size).toBe(10)
    expect(new Set(seed.assets.map((entry) => entry.serial)).size).toBe(10)
    expect(new Set(seed.assets.map((entry) => entry.status)).size).toBe(3)
    expect(seed.assets.some((entry) => lifecycleFlags(entry, now).calibrationDue)).toBe(true)
    expect(seed.assets.some((entry) => lifecycleFlags(entry, now).replacementRecommended)).toBe(true)
    expect(seed.assets.filter((entry) => entry.room === 'V313')).toHaveLength(8)
    expect(seed.assets.filter((entry) => entry.room === 'V302A').map((entry) => entry.id)).toEqual(['V313-PSU-007', 'V313-LGA-010'])
    expect(seed.assets.every((entry) => !entry.photoDataUrl)).toBe(true)
  })

  it('persists room changes and filters reports without adding a sixth column', async () => {
    const storage = memoryStorage()
    vi.stubGlobal('sessionStorage', storage)
    const service = new MockService(true, () => now)
    const original = (await service.listAssets('technician'))[0]
    await service.saveAsset('technician', { ...original, room: 'V302A' })
    const reloaded = new MockService(true, () => now)
    expect((await reloaded.listAssets('student')).find((entry) => entry.id === original.id)?.room).toBe('V302A')
    const report = await reloaded.reports('auditor', '2026-01-01', '2026-12-31', 'V302A')
    expect(report).toHaveLength(3)
    expect(report.every((row) => Object.keys(row).join(',') === REPORT_COLUMNS.join(','))).toBe(true)
    expect(report.some((row) => row.Unit.includes(original.id))).toBe(true)
    await expect(service.saveAsset('technician', { ...original, room: 'V999' as LaboratoryRoom })).rejects.toThrow('laboratory room')
  })

  it('migrates existing session assets with no room to V313', async () => {
    const seed = createSeed(now)
    const storage = memoryStorage()
    const legacyAssets = seed.assets.map((entry) => {
      const legacy: Partial<Asset> = { ...entry }
      delete legacy.room
      return legacy
    })
    storage.setItem('v313-demo-state-v1', JSON.stringify({ assets: legacyAssets, history: seed.history }))
    storage.setItem('v313-demo-borrowers-v2', JSON.stringify(seed.borrowers))
    vi.stubGlobal('sessionStorage', storage)
    const migrated = await new MockService(true, () => now).listAssets('student')
    expect(migrated).toHaveLength(10)
    expect(migrated.every((entry) => entry.room === 'V313')).toBe(true)
  })

  it('saves and clears an uploaded photo and rejects URLs, invalid image data and oversize photos', async () => {
    const service = new MockService(false, () => now)
    const original = (await service.listAssets('technician'))[0]
    await service.saveAsset('technician', { ...original, photoDataUrl: tinyPng })
    const saved = (await service.listAssets('student')).find((entry) => entry.id === original.id)!
    expect(saved.photoDataUrl).toBe(tinyPng)
    for (const photoDataUrl of ['https://example.com/photo.png', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/jpeg;base64,aW52YWxpZA==', `data:image/jpeg;base64,${'A'.repeat(MAX_ASSET_PHOTO_DATA_URL_LENGTH)}`]) {
      await expect(service.saveAsset('technician', { ...saved, photoDataUrl })).rejects.toThrow('photo')
      expect((await service.listAssets('student')).find((entry) => entry.id === original.id)?.photoDataUrl).toBe(tinyPng)
    }
    await service.saveAsset('technician', { ...saved, photoDataUrl: undefined })
    expect((await service.listAssets('student')).find((entry) => entry.id === original.id)).not.toHaveProperty('photoDataUrl')
  })

  it('rolls back state and both storage records when a photo save exceeds available storage', async () => {
    const storage = memoryStorage()
    vi.stubGlobal('sessionStorage', storage)
    const service = new MockService(true, () => now)
    await service.reset()
    const original = (await service.listAssets('technician'))[0]
    const originalPublic = storage.getItem('v313-demo-state-v1')
    const originalPrivate = storage.getItem('v313-demo-borrowers-v2')
    const save = storage.setItem
    let failNextPrivateWrite = true
    storage.setItem = (key, value) => {
      if (key === 'v313-demo-borrowers-v2' && failNextPrivateWrite) {
        failNextPrivateWrite = false
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      }
      save(key, value)
    }
    await expect(service.saveAsset('technician', { ...original, room: 'V302A', photoDataUrl: tinyPng })).rejects.toThrow('Changes were not saved')
    expect((await service.listAssets('technician'))[0]).toEqual(original)
    expect(storage.getItem('v313-demo-state-v1')).toBe(originalPublic)
    expect(storage.getItem('v313-demo-borrowers-v2')).toBe(originalPrivate)
    expect(originalPublic).not.toContain('borrowerId')
  })
})

describe('usability helpers', () => {
  it('converts HH:MM durations to decimal hours and back', () => {
    expect(durationToHours(0, 15)).toBe(0.25)
    expect(durationToHours(1, 45)).toBe(1.75)
    expect(durationToHours(0, 1)).toBe(0.02)
    expect(formatDuration(1.75)).toBe('1:45')
    expect(formatDuration(0.25)).toBe('0:15')
    expect(formatDuration(2.26)).toBe('2:15')
    expect(formatDuration(0)).toBe('0:00')
  })

  it('adds calendar days and finds the calibration due date', () => {
    expect(addDaysISO('2026-11-17', 14)).toBe('2026-12-01')
    expect(addDaysISO('2026-12-25', 14)).toBe('2027-01-08')
    expect(calibrationDueDate({ lastCalibratedOn: '2024-02-29' })).toBe('2027-02-28')
  })
})

describe('borrower code format', () => {
  it('accepts six letters or digits, in any case and with surrounding spaces', () => {
    for (const code of ['K7Q2MX', ' k7q2mx ', '000000', 'ABCDEF']) expect(isValidBorrowerCode(code)).toBe(true)
  })
  it('rejects student numbers and anything that is not six letters or digits', () => {
    for (const code of ['', 'K7Q2', 'K7Q2MXA', '12345678', 'CPE-20261234', 'K7-Q2M', 'K7Q 2M', '1'.repeat(101)]) expect(isValidBorrowerCode(code)).toBe(false)
  })
})

describe('technician feedback rules (Integration Review A-2 to A-5)', () => {
  it('sets the due time 15 minutes before the class ends', () => {
    const now = new Date(2026, 10, 23, 13, 0)
    const ends = classEndToday('15:30', now)!
    expect(new Date(ends).getHours()).toBe(15)
    expect(dueFromClassEnd(ends)!.getTime()).toBe(new Date(2026, 10, 23, 15, 15).getTime())
    expect(classEndToday('25:00', now)).toBeNull()
    expect(classEndToday('', now)).toBeNull()
    expect(dueFromClassEnd('15:30')).toBeNull()
  })

  it('flags open checkouts past their due time and returns waiting for inspection', () => {
    const now = new Date('2026-11-23T08:00:00Z')
    expect(isOverdue({ dueAt: '2026-11-23T07:59:00Z' }, now)).toBe(true)
    expect(isOverdue({ dueAt: '2026-11-23T08:30:00Z' }, now)).toBe(false)
    expect(isOverdue({ dueAt: '2026-11-23T07:00:00Z', returnedAt: '2026-11-23T07:30:00Z' }, now)).toBe(false)
    expect(isOverdue({}, now)).toBe(false)
    expect(awaitingInspection({ returnedAt: '2026-11-23T07:30:00Z' })).toBe(true)
    expect(awaitingInspection({ returnedAt: '2026-11-23T07:30:00Z', inspectedAt: '2026-11-23T07:40:00Z' })).toBe(false)
    expect(hasOutstandingLiability({ liability: 'Reimbursement required' })).toBe(true)
    expect(hasOutstandingLiability({ liability: 'Settled' })).toBe(false)
  })

  it('keeps the public usage shape free of the student ID but includes the student notice', () => {
    const shaped = publicUsage({ id: 'u', assetId: 'A', category: 'Others', checkedOutAt: '2026-11-23T01:00:00Z', returnedAt: '2026-11-23T02:00:00Z', hours: 1, condition: 'Needs Repair', remarks: 'r', liability: 'Replacement required', liabilityNotes: 'Replace probe.', inspectedAt: '2026-11-23T02:10:00Z', dueAt: '2026-11-23T01:45:00Z', borrowerId: 'SECRET-1' } as TechnicianUsage)
    expect(JSON.stringify(shaped)).not.toContain('SECRET-1')
    expect(shaped).toMatchObject({ liability: 'Replacement required', liabilityNotes: 'Replace probe.', dueAt: '2026-11-23T01:45:00Z' })
  })
})

describe('default return remarks', () => {
  it('uses a remark matching the condition only when a technician enters none', () => {
    expect(returnRemarks('Minor Wear', '   ')).toBe(DEFAULT_RETURN_REMARKS['Minor Wear'])
    expect(returnRemarks('Needs Repair', '')).toMatch(/repair/i)
    expect(returnRemarks('Serviceable / Good', ' Loose probe tip ')).toBe('Loose probe tip')
  })
  it('gives students a default that does not claim a condition', () => {
    expect(returnRemarks(null, '')).toBe(DEFAULT_STUDENT_RETURN_REMARKS)
    expect(DEFAULT_STUDENT_RETURN_REMARKS).not.toMatch(/good|wear|repair/i)
    expect(returnRemarks(null, 'Cable is loose')).toBe('Cable is loose')
  })
})
