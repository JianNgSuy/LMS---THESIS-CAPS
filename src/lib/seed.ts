import { localDateISO, type Asset, type BorrowerLink, type Usage } from './domain'

export interface DemoState { assets: Asset[]; history: Usage[]; borrowers: BorrowerLink[] }

export function createSeed(now = new Date()): DemoState {
  const dateAgo = (years: number, days = 0) => {
    const result = new Date(now.getFullYear() - years, now.getMonth(), now.getDate(), 12)
    result.setDate(result.getDate() - days)
    return localDateISO(result)
  }
  const dateOffset = (days: number) => dateAgo(0, -days)
  const stampAgo = (days: number, hour: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour)
    return date.toISOString()
  }
  const assets: Asset[] = [
    { room: 'V313', id: 'V313-OSC-001', name: 'Digital Storage Oscilloscope', model: 'DS1054Z', manufacturer: 'Rigol', serial: 'DS1ZA224905173', purchasedOn: dateAgo(2, 40), lastCalibratedOn: dateAgo(1, 12), status: 'Available', condition: 'Serviceable / Good', remarks: 'Four channels verified. Probe compensation checked.' },
    { room: 'V313', id: 'V313-PSU-002', name: 'Programmable DC Power Supply', model: 'DP832', manufacturer: 'Rigol', serial: 'DP8C224300721', purchasedOn: dateAgo(2, 20), lastCalibratedOn: dateAgo(1, 10), status: 'Available', condition: 'Serviceable / Good', remarks: 'Three outputs operational. Leads inspected.' },
    { room: 'V313', id: 'V313-FGN-003', name: 'Function Generator', model: '33500B', manufacturer: 'Keysight', serial: 'MY59003124', purchasedOn: dateAgo(3, 20), lastCalibratedOn: dateAgo(1, 25), status: 'In Use', condition: 'Serviceable / Good', remarks: 'Last inspection passed. Currently in an instructional session.' },
    { room: 'V313', id: 'V313-LGA-004', name: 'Logic Analyzer', model: 'Logic Pro 16', manufacturer: 'Saleae', serial: 'SLP16-220843', purchasedOn: dateAgo(2, 10), lastCalibratedOn: dateAgo(1, 5), status: 'In Use', condition: 'Minor Wear', remarks: 'Test clip housing shows cosmetic wear; all channels functional.' },
    { room: 'V313', id: 'V313-SPA-005', name: 'Spectrum Analyzer', model: 'DSA815-TG', manufacturer: 'Rigol', serial: 'DSA8A20310291', purchasedOn: dateAgo(4, 100), lastCalibratedOn: dateAgo(3, 18), status: 'Available', condition: 'Serviceable / Good', remarks: 'Calibration interval reached. Technician review required.' },
    { room: 'V313', id: 'V313-OSC-006', name: 'Digital Storage Oscilloscope', model: 'TBS1052B', manufacturer: 'Tektronix', serial: 'C032684', purchasedOn: dateAgo(6, 30), lastCalibratedOn: dateAgo(3, 120), status: 'Available', condition: 'Minor Wear', remarks: 'Calibration due; lifecycle replacement review recommended.' },
    { room: 'V302A', id: 'V313-PSU-007', name: 'Programmable DC Power Supply', model: 'E36312A', manufacturer: 'Keysight', serial: 'MY60001638', purchasedOn: dateAgo(5, 75), lastCalibratedOn: dateAgo(1, 20), status: 'Available', condition: 'Serviceable / Good', remarks: 'Operating normally. Five-year replacement review recommended.' },
    { room: 'V313', id: 'V313-SPA-008', name: 'Spectrum Analyzer', model: 'FPC1000', manufacturer: 'Rohde & Schwarz', serial: '1012.0000K03-10824', purchasedOn: dateAgo(4, 30), lastCalibratedOn: dateAgo(3, 30), status: 'In Transit / Out for Calibration', condition: 'Serviceable / Good', remarks: 'Sent for scheduled calibration. Awaiting return to V313.', transitStart: dateOffset(-7), estimatedReturn: dateOffset(5) },
    { room: 'V313', id: 'V313-FGN-009', name: 'Function Generator', model: 'AFG1022', manufacturer: 'Tektronix', serial: 'C018425', purchasedOn: dateAgo(4, 60), lastCalibratedOn: dateAgo(3, 45), status: 'In Transit / Out for Calibration', condition: 'Needs Repair', remarks: 'Output instability reported. Calibration and service evaluation underway.', transitStart: dateOffset(-12), estimatedReturn: dateOffset(-1) },
    { room: 'V302A', id: 'V313-LGA-010', name: 'Logic Analyzer', model: '16861A', manufacturer: 'Keysight', serial: 'MY56002091', purchasedOn: dateAgo(1, 70), lastCalibratedOn: dateAgo(0, 90), status: 'Available', condition: 'Serviceable / Good', remarks: 'Acquisition self-check passed; ready for use.' },
  ]
  const history: Usage[] = []
  const borrowers: BorrowerLink[] = []
  assets.forEach((asset, index) => {
    for (let session = 0; session < 3; session++) {
      const id = `DEMO-USE-${String(index + 1).padStart(2, '0')}-${session + 1}`
      const days = 15 + session * 12 + index
      history.push({ id, assetId: asset.id, category: ['Instructional', 'Thesis/Research', 'Others'][session] as Usage['category'], checkedOutAt: stampAgo(days, 9), returnedAt: stampAgo(days, 12 + session), hours: 3 + session, condition: asset.condition, remarks: session === 0 ? 'Practical laboratory session completed.' : session === 1 ? 'Research measurement session completed.' : 'Equipment familiarization completed.' })
      borrowers.push({ usageId: id, borrowerId: `DEMO-${20240000 + index * 100 + session + 1}` })
    }
    if (asset.status === 'In Use') {
      const id = `DEMO-ACTIVE-${index + 1}`
      history.push({ id, assetId: asset.id, category: index === 2 ? 'Instructional' : 'Thesis/Research', checkedOutAt: new Date(now.getTime() - 3600000).toISOString(), hours: 0, condition: asset.condition, remarks: '' })
      borrowers.push({ usageId: id, borrowerId: `DEMO-${20240040 + index}` })
    }
  })
  return { assets, history, borrowers }
}
