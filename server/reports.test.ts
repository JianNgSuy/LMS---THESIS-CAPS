import { describe, expect, it } from 'vitest'
import { reportCsv, reportDefinition, reportPdf } from './reports'
import type { ReportRow } from '../src/lib/domain'

const columns = ['Unit', 'Date Purchased', 'Hours Utilized', 'Remarks', 'Condition']
const row: ReportRow = {
  Unit: 'Oscilloscope, "Lab Unit" / V313-001', 'Date Purchased': '2024-01-01',
  'Hours Utilized': '4 h (Instructional: 1 h; Thesis/Research: 2 h; Others: 1 h)', Remarks: 'Calibration complete.\nReturned to V313.', Condition: 'Serviceable / Good',
}

describe('server-generated utilization exports', () => {
  it('uses exactly five CSV columns, escapes embedded quotes/newlines and omits extraneous identity fields', () => {
    const csv = reportCsv([{ ...row, borrowerId: 'PRIVATE-STUDENT-ID' } as ReportRow])
    expect(csv.split('\r\n')[0]).toBe(`\ufeff${columns.join(',')}`)
    expect(csv).toContain('"Oscilloscope, ""Lab Unit"" / V313-001"')
    expect(csv).toContain('"Calibration complete.\nReturned to V313."')
    expect(csv).not.toContain('borrowerId')
    expect(csv).not.toContain('PRIVATE-STUDENT-ID')
  })

  it.each(['=HYPERLINK("https://attacker.example")', '+SUM(1,2)', '-1+2', '@SUM(1,2)', '\t=1+1', '\r=1+1'])('escapes a spreadsheet formula in free text (%s)', formula => {
    const csv = reportCsv([{ ...row, Remarks: formula }])
    expect(csv).toContain(`'${formula.replace(/"/g, '""')}`)
  })

  it('preserves the five headers and categorized totals in the printable PDF table', () => {
    const definition = reportDefinition([{ ...row, borrowerId: 'PRIVATE-STUDENT-ID' } as ReportRow], '2026-10-01', '2026-10-15', 'V302A')
    const content = definition.content as Array<{ table?: { body: { text: string }[][] } }>
    const table = content.find(block => block.table)?.table
    expect(definition.pageOrientation).toBe('landscape')
    expect(table?.body[0].map(cell => cell.text)).toEqual(columns)
    expect(table?.body).toHaveLength(2)
    expect(table?.body.every(cells => cells.length === 5)).toBe(true)
    expect(table?.body[1][2].text).toBe(row['Hours Utilized'])
    expect(JSON.stringify(definition)).toContain('V302A')
    expect(JSON.stringify(definition)).not.toContain('PRIVATE-STUDENT-ID')
  })

  it('generates a complete PDF buffer using local standard fonts', async () => {
    const pdf = await reportPdf([row], '2026-10-01', '2026-10-15', 'V313')
    expect(Buffer.isBuffer(pdf)).toBe(true)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.subarray(-128).toString()).toContain('%%EOF')
    expect(pdf.byteLength).toBeGreaterThan(1000)
  })

  it('generates valid empty-period exports with the same five-column format', async () => {
    expect(reportCsv([])).toBe(`\ufeff${columns.join(',')}\r\n`)
    const pdf = await reportPdf([], '2027-01-01', '2027-01-31', 'V313')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })
})
