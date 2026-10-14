import { describe, expect, it } from 'vitest'
import { REPORT_COLUMNS, buildReportRows, categoryTotals, inclusiveDateRange, lifecycleFlags, localDateISO, parseLocalDate, reportToCsv, type Asset, type Usage } from './domain'
import { MockService } from './mock-service'
import { createSeed } from './seed'

const now = new Date(2026, 9, 14, 12)
const asset: Asset = {
  id: 'TEST-001', name: 'Oscilloscope', model: 'DS1054Z', manufacturer: 'Rigol', serial: 'SERIAL-001', purchasedOn: '2021-10-14', lastCalibratedOn: '2023-10-14', status: 'Available', condition: 'Serviceable / Good', remarks: 'Calibration review due.',
}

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
    const service = new MockService(false, () => now)
    const available = (await service.listAssets('student')).find((entry) => entry.status === 'Available')!
    const initial = categoryTotals((await service.listHistory('student', available.id)))
    await service.checkout('student', { assetId: available.id, borrowerId: 'PRIVATE-123', category: 'Thesis/Research' })
    expect((await service.listAssets('student')).find((entry) => entry.id === available.id)?.status).toBe('In Use')
    await expect(service.checkout('student', { assetId: available.id, borrowerId: 'SECOND', category: 'Others' })).rejects.toThrow('Only available')
    await service.returnAsset('student', { assetId: available.id, hours: 2.75, condition: 'Minor Wear', remarks: 'Probe jacket has minor wear.' })
    const history = await service.listHistory('student', available.id)
    expect(JSON.stringify(history)).not.toContain('PRIVATE-123')
    expect(categoryTotals(history)['Thesis/Research']).toBe(initial['Thesis/Research'] + 2.75)
    expect((await service.listAssets('student')).find((entry) => entry.id === available.id)?.status).toBe('Available')
    expect((await service.listHistory('technician', available.id)).at(-1)).toMatchObject({ borrowerId: 'PRIVATE-123', checkedOutAt: now.toISOString(), returnedAt: now.toISOString() })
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

  it('validates missing identities, positive finite hours and duplicate serialized equipment', async () => {
    const service = new MockService(false, () => now)
    const assets = await service.listAssets('technician')
    await expect(service.checkout('student', { assetId: assets[0].id, borrowerId: ' ', category: 'Instructional' })).rejects.toThrow('Borrower ID')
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
    await expect(service.sendForCalibration('technician', { assetId: flagged.id, transitStart: '2026-10-14', estimatedReturn: '' })).rejects.toThrow()
    await expect(service.sendForCalibration('technician', { assetId: flagged.id, transitStart: '2026-10-14', estimatedReturn: '2026-10-13' })).rejects.toThrow()
    await service.sendForCalibration('technician', { assetId: flagged.id, transitStart: '2026-10-14', estimatedReturn: '2026-10-21' })
    expect((await service.listAssets('student')).find((entry) => entry.id === flagged.id)).toMatchObject({ status: 'In Transit / Out for Calibration', estimatedReturn: '2026-10-21' })
    await service.completeCalibration('technician', flagged.id, '2026-10-14')
    const returned = (await service.listAssets('student')).find((entry) => entry.id === flagged.id)!
    expect(returned).toMatchObject({ status: 'Available', lastCalibratedOn: '2026-10-14' })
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
  })
})
