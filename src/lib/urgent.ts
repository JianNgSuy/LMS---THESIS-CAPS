import { calendarDaysUntil, calibrationDueDate, lifecycleFlags, parseLocalDate, type Asset } from './domain'

/**
 * 0 = calibration return overdue (red), 1 = calibration due (amber), 2 = needs repair only.
 * Calibration-due items sit above repair-only items so the technician sees them first.
 */
export type UrgencyLevel = 0 | 1 | 2
export type UrgentAction = 'calibration' | 'complete'

export interface UrgentAsset {
  asset: Asset
  reasons: string[]
  priority: UrgencyLevel
  overdueDays: number
  /** Days since the calibration interval ended (0 on the due date). */
  calibrationDueDays: number
  /** The workflow that resolves the item, when one applies to its current status. */
  action?: UrgentAction
}

export const urgencyClass: Record<UrgencyLevel, string> = { 0: 'is-overdue', 1: 'is-due', 2: 'is-repair' }

/** Urgency uses maintenance facts only; it never needs borrower records. */
export function getUrgentAssets(assets: Asset[], today: string): UrgentAsset[] {
  const now = parseLocalDate(today)
  const selected = new Map<string, UrgentAsset>()

  for (const asset of assets) {
    if (selected.has(asset.id)) continue
    const inTransit = asset.status === 'In Transit / Out for Calibration'
    const daysUntilReturn = inTransit && asset.estimatedReturn
      ? calendarDaysUntil(asset.estimatedReturn, now)
      : 0
    const overdueDays = Math.max(0, -daysUntilReturn)
    const needsRepair = asset.condition === 'Needs Repair'
    const calibrationDue = !inTransit && lifecycleFlags(asset, now).calibrationDue
    const calibrationDueDays = calibrationDue ? Math.max(0, -calendarDaysUntil(calibrationDueDate(asset), now)) : 0
    const reasons: string[] = []

    if (overdueDays > 0) reasons.push(`Calibration return ${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue`)
    if (calibrationDue) reasons.push('Calibration Due')
    if (needsRepair) reasons.push('Needs repair')
    if (reasons.length === 0) continue

    selected.set(asset.id, {
      asset,
      reasons,
      priority: overdueDays > 0 ? 0 : calibrationDue ? 1 : 2,
      overdueDays,
      calibrationDueDays,
      action: inTransit ? 'complete' : calibrationDue && asset.status === 'Available' ? 'calibration' : undefined,
    })
  }

  return [...selected.values()].sort((left, right) =>
    left.priority - right.priority
    || right.overdueDays - left.overdueDays
    || right.calibrationDueDays - left.calibrationDueDays
    || left.asset.id.localeCompare(right.asset.id),
  )
}
