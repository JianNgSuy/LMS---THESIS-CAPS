import { stringify } from 'csv-stringify/sync'
import pdfmake from 'pdfmake'
import type { TDocumentDefinitions, TableCell } from 'pdfmake/interfaces'
import { REPORT_COLUMNS, type ReportRow } from '../src/lib/domain.js'
pdfmake.addFonts({ Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' } })
pdfmake.setUrlAccessPolicy(() => false)
pdfmake.setLocalAccessPolicy(path => ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'].includes(path))
export function reportCsv(rows: ReportRow[]): string {
  return '\ufeff' + stringify(rows, { header: true, columns: [...REPORT_COLUMNS], escape_formulas: true, record_delimiter: '\r\n', quoted_match: /[\r\n]/ })
}
export function reportDefinition(rows: ReportRow[], from: string, to: string, room: string): TDocumentDefinitions {
  return {
    pageSize: 'A4', pageOrientation: 'landscape', pageMargins: [32, 32, 32, 32], defaultStyle: { font: 'Helvetica', fontSize: 8, color: '#263b35' },
    info: { title: `Laboratory Utilization Report - ${room}`, author: 'DLSU Computer Engineering Laboratories' },
    content: [
      { text: 'Equipment Utilization Report', fontSize: 18, bold: true, color: '#006A4E', margin: [0, 0, 0, 7] },
      { text: `De La Salle University | Laboratory Management System | ${room}`, margin: [0, 0, 0, 4] },
      { text: `Reporting period: ${from} to ${to}`, margin: [0, 0, 0, 14] },
      { table: { headerRows: 1, widths: ['25%', '12%', '27%', '24%', '12%'], body: [
        REPORT_COLUMNS.map<TableCell>(text => ({ text, bold: true, fillColor: '#e7efe9', margin: [3, 5, 3, 5] })),
        ...rows.map(row => REPORT_COLUMNS.map<TableCell>(column => ({ text: row[column], margin: [3, 5, 3, 5] }))),
      ] }, layout: { hLineColor: () => '#d5ded8', vLineColor: () => '#d5ded8', hLineWidth: () => 0.5, vLineWidth: () => 0.5 } },
    ], footer: (page, count) => ({ text: `Page ${page} of ${count}`, alignment: 'right', margin: [32, 10, 32, 0], fontSize: 8 }),
  }
}
export async function reportPdf(rows: ReportRow[], from: string, to: string, room: string): Promise<Buffer> {
  return pdfmake.createPdf(reportDefinition(rows, from, to, room)).getBuffer()
}
