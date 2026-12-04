export type Role = 'student' | 'technician' | 'auditor'
export type Category = 'Instructional' | 'Thesis/Research' | 'Others'
export type AssetStatus = 'Available' | 'In Use' | 'In Transit / Out for Calibration'
export type Condition = 'Serviceable / Good' | 'Minor Wear' | 'Needs Repair'
/** Replacement / reimbursement status a technician sets after inspecting a return (technician feedback F-2 to F-4). */
export type Liability = 'None' | 'Replacement required' | 'Reimbursement required' | 'Settled'
export const LIABILITY_STATUSES: Liability[] = ['None', 'Replacement required', 'Reimbursement required', 'Settled']
export const OUTSTANDING_LIABILITY: Liability[] = ['Replacement required', 'Reimbursement required']
/** Student handbook: equipment is returned 15 minutes before the class ends (technician feedback F-5). */
export const RETURN_BEFORE_CLASS_END_MINUTES = 15
export const BORROWING_AGREEMENT = 'I am responsible for this equipment while it is borrowed. I will return it in good condition, 15 minutes before my class ends. If it is damaged or lost, I will replace it or pay for its repair or replacement as the laboratory decides.'
export const LABORATORIES = ['V313', 'V302A'] as const
export type LaboratoryRoom = (typeof LABORATORIES)[number]
export const MAX_ASSET_PHOTO_DATA_URL_LENGTH = 500_000
/**
 * Random six-character borrower code (letters and digits), issued on the paper borrowing form.
 * It is not derived from a student number, and no student ID is collected or stored.
 */
export const BORROWER_CODE_PATTERN = /^[A-Z0-9]{6}$/
export const BORROWER_CODE_MESSAGE = 'Enter a valid borrower code: 6 letters or digits, e.g. K7Q2MX.'
export function normalizeBorrowerCode(value: string) { return value.trim().toUpperCase() }
export function isValidBorrowerCode(value: string) { return BORROWER_CODE_PATTERN.test(normalizeBorrowerCode(value)) }

export interface Asset {
  id: string
  name: string
  model: string
  manufacturer: string
  /** Product (manufacturer) serial number. */
  serial: string
  /** DLSU Asset Management Office serial number, on the AMO sticker of every unit. */
  amoNumber?: string
  room: LaboratoryRoom
  photoDataUrl?: string
  purchasedOn: string
  lastCalibratedOn: string
  status: AssetStatus
  condition: Condition
  remarks: string
  transitStart?: string
  estimatedReturn?: string
  /** When the current checkout is due back (In Use only). */
  dueAt?: string
}

/** Public transaction shape. Borrower identity is deliberately a separate record. */
export interface Usage {
  id: string
  assetId: string
  category: Category
  checkedOutAt: string
  returnedAt?: string
  hours: number
  condition: Condition
  remarks: string
  dueAt?: string
  /** Set once a technician has inspected the returned equipment. */
  inspectedAt?: string
  liability?: Liability
  /** Written by the technician for the student to read. */
  liabilityNotes?: string
}

export interface TechnicianUsage extends Usage { borrowerId: string }
export interface BorrowerLink { usageId: string; borrowerId: string }
export const CATEGORIES: Category[] = ['Instructional', 'Thesis/Research', 'Others']
export const CONDITIONS: Condition[] = ['Serviceable / Good', 'Minor Wear', 'Needs Repair']
export const ASSET_STATUSES: AssetStatus[] = ['Available', 'In Use', 'In Transit / Out for Calibration']
/** Allowance over the elapsed checkout time: one 0.25 h input step, which also absorbs small clock differences. */
export const RETURN_HOURS_GRACE = 0.25

/** Utilized hours cannot exceed the wall-clock time the equipment was out, plus the grace allowance. */
export function maxReturnHours(checkedOutAt: string, returnedAt: Date = new Date()): number {
  const elapsed = (returnedAt.getTime() - new Date(checkedOutAt).getTime()) / 3_600_000
  return Math.max(0, Math.floor((elapsed + RETURN_HOURS_GRACE) * 100) / 100)
}

export function returnHoursLimitMessage(limit: number): string {
  return `Utilized hours cannot exceed the time since checkout (at most ${limit} h).`
}

/** Remark saved when a return is recorded without one, matching the selected condition. */
export const DEFAULT_RETURN_REMARKS: Record<Condition, string> = {
  'Serviceable / Good': 'Returned in good working condition. No issues reported.',
  'Minor Wear': 'Returned with minor wear. Still functional; no repair needed.',
  'Needs Repair': 'Returned needing repair. Technician inspection required before next use.',
}

/** Students do not grade the condition (F-2), so their default does not claim one. */
export const DEFAULT_STUDENT_RETURN_REMARKS = 'No issues reported by the borrower. Awaiting technician inspection.'

/** Remarks to save: what was typed, otherwise the condition's default (technician) or the student default. */
export function returnRemarks(condition: Condition | null, remarks: string): string {
  return remarks.trim() || (condition ? DEFAULT_RETURN_REMARKS[condition] : DEFAULT_STUDENT_RETURN_REMARKS)
}

export const REPORT_COLUMNS = ['Unit', 'Date Purchased', 'Hours Utilized', 'Remarks', 'Condition'] as const
export type ReportRow = Record<(typeof REPORT_COLUMNS)[number], string>
export type CategoryTotals = Record<Category, number> & { total: number }

export function localDateISO(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** Calendar dates are constructed locally, avoiding UTC-midnight date shifts. */
export function parseLocalDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Enter a valid date (YYYY-MM-DD).')
  const [year, month, day] = value.split('-').map(Number)
  const result = new Date(year, month - 1, day)
  if (localDateISO(result) !== value) throw new Error('Enter a valid calendar date.')
  return result
}

function anniversary(date: Date, years: number): Date {
  // A February 29 anniversary falls on February 28 in a non-leap year.
  const year = date.getFullYear() + years
  const lastDay = new Date(year, date.getMonth() + 1, 0).getDate()
  return new Date(year, date.getMonth(), Math.min(date.getDate(), lastDay))
}

export function lifecycleFlags(asset: Asset, now = new Date()) {
  const today = parseLocalDate(localDateISO(now))
  return {
    calibrationDue: today >= anniversary(parseLocalDate(asset.lastCalibratedOn), 3),
    replacementRecommended: today >= anniversary(parseLocalDate(asset.purchasedOn), 5),
  }
}

/** The date the three-year calibration interval ends (YYYY-MM-DD). */
export function calibrationDueDate(asset: Pick<Asset, 'lastCalibratedOn'>): string {
  return localDateISO(anniversary(parseLocalDate(asset.lastCalibratedOn), 3))
}

/** Adds whole calendar days to a YYYY-MM-DD date. */
export function addDaysISO(value: string, days: number): string {
  const date = parseLocalDate(value)
  date.setDate(date.getDate() + days)
  return localDateISO(date)
}

/** Converts an HH:MM duration to decimal hours, rounded to 0.01 h (15 min = 0.25 h). */
export function durationToHours(hours: number, minutes: number): number {
  return Math.round((hours + minutes / 60) * 100) / 100
}

/** Shows decimal hours as H:MM, rounding down so a limit is never overstated (1.75 → 1:45). */
export function formatDuration(decimalHours: number): string {
  const totalMinutes = Math.max(0, Math.floor(Math.round(decimalHours * 6000) / 100))
  return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, '0')}`
}

export function calendarDaysUntil(value: string, now = new Date()): number {
  const target = parseLocalDate(value)
  // UTC is used only to measure distance between local calendar components (DST-safe).
  return Math.round((Date.UTC(target.getFullYear(), target.getMonth(), target.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000)
}

export function inclusiveDateRange(from: string, to: string) {
  const start = parseLocalDate(from)
  const end = parseLocalDate(to)
  if (start > end) throw new Error('The end date must be on or after the start date.')
  end.setHours(23, 59, 59, 999)
  return { start, end }
}

export function categoryTotals(history: Usage[], from?: string, to?: string): CategoryTotals {
  const totals: CategoryTotals = { Instructional: 0, 'Thesis/Research': 0, Others: 0, total: 0 }
  const range = from && to ? inclusiveDateRange(from, to) : undefined
  for (const entry of history) {
    if (!entry.returnedAt) continue
    const returned = new Date(entry.returnedAt)
    if (range && (returned < range.start || returned > range.end)) continue
    totals[entry.category] += entry.hours
    totals.total += entry.hours
  }
  for (const key of [...CATEGORIES, 'total'] as const) totals[key] = Math.round(totals[key] * 100) / 100
  return totals
}

export function buildReportRows(assets: Asset[], history: Usage[], from: string, to: string): ReportRow[] {
  inclusiveDateRange(from, to)
  return assets.map((asset) => {
    const totals = categoryTotals(history.filter((usage) => usage.assetId === asset.id), from, to)
    return {
      Unit: `${asset.name} · ${asset.id}${asset.amoNumber ? ` · AMO ${asset.amoNumber}` : ''} / ${asset.serial}`,
      'Date Purchased': asset.purchasedOn,
      'Hours Utilized': `${totals.total} h (Instructional: ${totals.Instructional} h; Thesis/Research: ${totals['Thesis/Research']} h; Others: ${totals.Others} h)`,
      Remarks: asset.remarks,
      Condition: asset.condition,
    }
  })
}

function csvCell(value: string): string {
  // Prevent formula execution when a free-text ID, serial or note opens in Excel.
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safe.replace(/"/g, '""')}"`
}

export function reportToCsv(rows: ReportRow[]): string {
  return '\uFEFF' + [REPORT_COLUMNS.map(csvCell).join(','), ...rows.map((row) => REPORT_COLUMNS.map((key) => csvCell(row[key])).join(','))].join('\r\n')
}

export function publicUsage(usage: Usage | TechnicianUsage): Usage {
  // Enumerate the allowlist, rather than spreading an object that may gain private fields.
  return {
    id: usage.id,
    assetId: usage.assetId,
    category: usage.category,
    checkedOutAt: usage.checkedOutAt,
    ...(usage.returnedAt ? { returnedAt: usage.returnedAt } : {}),
    hours: usage.hours,
    condition: usage.condition,
    remarks: usage.remarks,
    ...(usage.dueAt ? { dueAt: usage.dueAt } : {}),
    ...(usage.inspectedAt ? { inspectedAt: usage.inspectedAt } : {}),
    ...(usage.liability ? { liability: usage.liability } : {}),
    ...(usage.liabilityNotes ? { liabilityNotes: usage.liabilityNotes } : {}),
  }
}

/** Builds the class end time for today from an HH:MM time input, as an ISO timestamp. */
export function classEndToday(time: string, now = new Date()): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time)
  if (!match) return null
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(match[1]), Number(match[2]))
  return end.toISOString()
}

/** Due time: 15 minutes before the class ends. Returns null for an invalid timestamp. */
export function dueFromClassEnd(classEndsAt: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(classEndsAt)) return null
  const end = new Date(classEndsAt)
  if (!Number.isFinite(end.getTime())) return null
  return new Date(end.getTime() - RETURN_BEFORE_CLASS_END_MINUTES * 60_000)
}

/** An open checkout past its due time. */
export function isOverdue(usage: Pick<Usage, 'returnedAt' | 'dueAt'>, now = new Date()): boolean {
  return !usage.returnedAt && Boolean(usage.dueAt) && new Date(usage.dueAt!).getTime() < now.getTime()
}

/** A return a technician still has to inspect. */
export function awaitingInspection(usage: Pick<Usage, 'returnedAt' | 'inspectedAt'>): boolean {
  return Boolean(usage.returnedAt) && !usage.inspectedAt
}

export function hasOutstandingLiability(usage: Pick<Usage, 'liability'>): boolean {
  return OUTSTANDING_LIABILITY.includes(usage.liability ?? 'None')
}
