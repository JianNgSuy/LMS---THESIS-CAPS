import { describe, expect, it } from 'vitest'
import { getUrgentAssets } from './urgent'
import { type Asset } from './domain'

const today = '2026-10-14'
const base: Asset = {
  id: 'TEST-001', name: 'Digital Storage Oscilloscope', model: 'DS1054Z', manufacturer: 'Rigol', serial: 'SERIAL-001', room: 'V313',
  purchasedOn: '2024-10-14', lastCalibratedOn: '2025-10-14', status: 'Available', condition: 'Serviceable / Good', remarks: '',
}

describe('urgent maintenance selection', () => {
  it('orders overdue calibration returns before calibration-due and repair-only assets', () => {
    const due: Asset = { ...base, id: 'DUE', lastCalibratedOn: '2023-10-14' }
    const repair: Asset = { ...base, id: 'REPAIR', condition: 'Needs Repair' }
    const overdue: Asset = { ...base, id: 'OVERDUE', status: 'In Transit / Out for Calibration', estimatedReturn: '2026-10-13' }
    const olderOverdue: Asset = { ...overdue, id: 'OLDER-OVERDUE', estimatedReturn: '2026-10-10' }
    expect(getUrgentAssets([due, repair, overdue, olderOverdue], today).map(entry => entry.asset.id)).toEqual(['OLDER-OVERDUE', 'OVERDUE', 'DUE', 'REPAIR'])
  })

  it('counts an asset once while retaining all applicable maintenance reasons', () => {
    const repairDue: Asset = { ...base, condition: 'Needs Repair', lastCalibratedOn: '2023-10-14' }
    const result = getUrgentAssets([repairDue, repairDue], today)
    expect(result).toHaveLength(1)
    expect(result[0].reasons).toEqual(['Calibration Due', 'Needs repair'])
    expect(result[0].priority).toBe(1)
  })

  it('does not flag today or future calibration returns and does not repeat calibration-due while in transit', () => {
    const transit: Asset = { ...base, status: 'In Transit / Out for Calibration', lastCalibratedOn: '2020-01-01' }
    expect(getUrgentAssets([
      { ...transit, id: 'TODAY', estimatedReturn: today },
      { ...transit, id: 'FUTURE', estimatedReturn: '2026-10-15' },
      { ...transit, id: 'NO-ESTIMATE' },
    ], today)).toEqual([])
    const overdue = getUrgentAssets([{ ...transit, estimatedReturn: '2026-10-13', condition: 'Needs Repair' }], today)[0]
    expect(overdue.reasons).toEqual(['Calibration return 1 day overdue', 'Needs repair'])
  })

  it('excludes replacement-only equipment, ordinary checkouts and clear assets', () => {
    expect(getUrgentAssets([
      { ...base, id: 'OLD', purchasedOn: '2019-01-01' },
      { ...base, id: 'IN-USE', status: 'In Use' },
      base,
    ], today)).toEqual([])
  })

  it('lists the longest-overdue calibration first and names the action that resolves each item', () => {
    const recent: Asset = { ...base, id: 'RECENT', lastCalibratedOn: '2023-10-10' }
    const older: Asset = { ...base, id: 'OLDER', lastCalibratedOn: '2023-06-01' }
    const inUse: Asset = { ...base, id: 'IN-USE-DUE', status: 'In Use', lastCalibratedOn: '2023-01-01' }
    const late: Asset = { ...base, id: 'LATE', status: 'In Transit / Out for Calibration', estimatedReturn: '2026-10-01' }
    const result = getUrgentAssets([recent, older, inUse, late], today)
    expect(result.map(entry => entry.asset.id)).toEqual(['LATE', 'IN-USE-DUE', 'OLDER', 'RECENT'])
    expect(result.map(entry => entry.action)).toEqual(['complete', undefined, 'calibration', 'calibration'])
    expect(result.find(entry => entry.asset.id === 'RECENT')?.calibrationDueDays).toBe(4)
  })

  it('uses the supplied local calendar day for exact calibration boundaries', () => {
    const due: Asset = { ...base, lastCalibratedOn: '2023-10-14' }
    expect(getUrgentAssets([due], '2026-10-13')).toEqual([])
    expect(getUrgentAssets([due], today)[0].reasons).toEqual(['Calibration Due'])
  })
})
